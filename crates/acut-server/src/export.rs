use acut_core::{average_ramp_speed, ClipKind, MediaKind, ProjectState};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command as ProcessCommand, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use uuid::Uuid;

fn detect_best_h264_encoder() -> &'static str {
    static ENCODER: OnceLock<&'static str> = OnceLock::new();
    ENCODER.get_or_init(|| {
        for &candidate in &["h264_nvenc", "h264_qsv", "h264_amf"] {
            let ok = ProcessCommand::new("ffmpeg")
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=256x144:r=15",
                    "-frames:v",
                    "1",
                    "-c:v",
                    candidate,
                    "-pix_fmt",
                    "yuv420p",
                    "-f",
                    "null",
                    "-",
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if ok {
                return candidate;
            }
        }
        "libx264"
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct StartExportRequest {
    pub output_path: String,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub fps: Option<f64>,
    #[serde(default)]
    pub crf: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartExportResponse {
    pub job_id: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub total_frames: u64,
    pub duration_sec: f64,
    pub encoder: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinishExportResponse {
    pub output_path: String,
    pub size_bytes: u64,
    pub frames_written: u64,
    #[serde(default)]
    pub encoder: String,
}

struct ActiveExportJob {
    output_path: PathBuf,
    expected_frame_bytes: usize,
    frames_written: u64,
    encoder: String,
    child: Child,
    stdin: Option<ChildStdin>,
    stderr_reader: Option<std::thread::JoinHandle<String>>,
}

#[derive(Clone, Default)]
pub struct ExportManager {
    jobs: Arc<Mutex<HashMap<String, ActiveExportJob>>>,
}

fn atempo_chain(mut speed: f64) -> Vec<String> {
    speed = speed.clamp(0.1, 10.0);
    let mut parts = Vec::new();
    while speed > 2.0 {
        parts.push("atempo=2.0".to_string());
        speed /= 2.0;
    }
    while speed < 0.5 {
        parts.push("atempo=0.5".to_string());
        speed /= 0.5;
    }
    parts.push(format!("atempo={:.4}", speed));
    parts
}

impl ExportManager {
    pub fn start_job(
        &self,
        state: &ProjectState,
        req: StartExportRequest,
    ) -> Result<StartExportResponse, String> {
        let width = ((req.width.unwrap_or(state.settings.width).clamp(128, 3840)) / 2) * 2;
        let height = ((req.height.unwrap_or(state.settings.height).clamp(128, 3840)) / 2) * 2;
        let fps = req.fps.unwrap_or(state.settings.fps).clamp(12.0, 60.0);
        let crf = req.crf.unwrap_or(18).clamp(12, 32);
        let duration_sec = state.total_duration_sec().max(0.5);
        let total_frames = (duration_sec * fps).ceil().max(1.0) as u64;

        let output_path = PathBuf::from(&req.output_path);
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }

        // Input 0: Raw RGBA frames streamed directly from the unified WebGL2 compositor
        let mut args: Vec<String> = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "error".into(),
            "-f".into(),
            "rawvideo".into(),
            "-vcodec".into(),
            "rawvideo".into(),
            "-pix_fmt".into(),
            "rgba".into(),
            "-s".into(),
            format!("{}x{}", width, height),
            "-r".into(),
            format!("{:.3}", fps),
            "-i".into(),
            "pipe:0".into(),
        ];

        // Collect all active unmuted audio sources across video & audio tracks
        let mut audio_filter_parts: Vec<String> = Vec::new();
        let mut audio_labels: Vec<String> = Vec::new();
        let mut next_input_idx: usize = 1;

        for clip in &state.clips {
            let track_muted = state
                .track_by_id(&clip.track_id)
                .map(|t| t.muted)
                .unwrap_or(false);
            if track_muted {
                continue;
            }
            if let ClipKind::Media {
                asset_id,
                source_start_sec,
                speed,
                speed_points,
                reversed,
                volume,
                fade_in_sec,
                fade_out_sec,
                eq_low_db,
                eq_mid_db,
                eq_high_db,
                duck_regions,
            } = &clip.kind
            {
                if *volume <= 0.01 {
                    continue;
                }
                let Some(asset) = state.asset_by_id(asset_id) else {
                    continue;
                };
                if asset.kind == MediaKind::Image || !asset.has_audio {
                    continue;
                }
                if !std::path::Path::new(&asset.path).exists() {
                    continue;
                }

                let spd = average_ramp_speed(speed_points, *speed).clamp(0.1, 10.0);
                let src_dur = (clip.duration_sec * spd).max(0.1);
                if *source_start_sec > 0.01 {
                    args.push("-ss".into());
                    args.push(format!("{:.3}", source_start_sec));
                }
                args.push("-t".into());
                args.push(format!("{:.3}", src_dur));
                args.push("-i".into());
                args.push(asset.path.clone());

                let mut steps = vec![
                    "aresample=44100".to_string(),
                    "aformat=sample_fmts=fltp:channel_layouts=stereo".to_string(),
                ];
                if *reversed {
                    steps.push("areverse".to_string());
                }
                if (spd - 1.0).abs() > 0.02 {
                    steps.extend(atempo_chain(spd));
                }
                if eq_low_db.abs() > 0.05 {
                    steps.push(format!("bass=g={:.2}:f=120:w=0.6", eq_low_db.clamp(-15.0, 15.0)));
                }
                if eq_mid_db.abs() > 0.05 {
                    steps.push(format!(
                        "equalizer=f=1000:t=q:w=1.0:g={:.2}",
                        eq_mid_db.clamp(-15.0, 15.0)
                    ));
                }
                if eq_high_db.abs() > 0.05 {
                    steps.push(format!(
                        "treble=g={:.2}:f=6000:w=0.6",
                        eq_high_db.clamp(-15.0, 15.0)
                    ));
                }
                if (*volume - 1.0).abs() > 0.02 {
                    steps.push(format!("volume={:.3}", volume.clamp(0.0, 2.0)));
                }
                for dr in duck_regions {
                    if dr.end_sec > dr.start_sec + 0.02 && (dr.gain - 1.0).abs() > 0.01 {
                        steps.push(format!(
                            "volume={:.3}:enable='between(t,{:.3},{:.3})'",
                            dr.gain.clamp(0.0, 1.0),
                            dr.start_sec.max(0.0),
                            dr.end_sec.max(0.0)
                        ));
                    }
                }
                if *fade_in_sec > 0.03 {
                    let fi = fade_in_sec.min(clip.duration_sec * 0.5);
                    steps.push(format!("afade=t=in:st=0:d={:.3}", fi));
                }
                if *fade_out_sec > 0.03 {
                    let fo = fade_out_sec.min(clip.duration_sec * 0.5);
                    let f_start = (clip.duration_sec - fo).max(0.0);
                    steps.push(format!("afade=t=out:st={:.3}:d={:.3}", f_start, fo));
                }
                steps.push("asetpts=PTS-STARTPTS".to_string());
                let delay_ms = (clip.start_sec * 1000.0).round() as u64;
                if delay_ms > 0 {
                    steps.push(format!("adelay={}|{}", delay_ms, delay_ms));
                }

                let label = format!("a{}", next_input_idx);
                audio_filter_parts.push(format!("[{}:a]{}[{}]", next_input_idx, steps.join(","), label));
                audio_labels.push(format!("[{}]", label));
                next_input_idx += 1;
            }
        }

        // Flip vertical orientation because WebGL readPixels origin is bottom-left
        let mut filter_complex_parts = vec!["[0:v]vflip,format=yuv420p[vout]".to_string()];

        if audio_labels.len() == 1 {
            filter_complex_parts.extend(audio_filter_parts);
            filter_complex_parts.push(format!(
                "{}aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[aout]",
                audio_labels[0]
            ));
        } else if audio_labels.len() > 1 {
            filter_complex_parts.extend(audio_filter_parts);
            filter_complex_parts.push(format!(
                "{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[aout]",
                audio_labels.join(""),
                audio_labels.len()
            ));
        }

        args.push("-filter_complex".into());
        args.push(filter_complex_parts.join(";"));
        args.push("-map".into());
        args.push("[vout]".into());

        if !audio_labels.is_empty() {
            args.extend([
                "-map".into(),
                "[aout]".into(),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "192k".into(),
            ]);
        } else {
            args.push("-an".into());
        }

        let chosen_enc = if width >= 256 && height >= 144 {
            detect_best_h264_encoder()
        } else {
            "libx264"
        };

        args.push("-c:v".into());
        args.push(chosen_enc.into());
        match chosen_enc {
            "h264_nvenc" => {
                args.extend([
                    "-preset".into(),
                    "p4".into(),
                    "-rc".into(),
                    "vbr".into(),
                    "-cq".into(),
                    crf.to_string(),
                ]);
            }
            "h264_qsv" => {
                args.extend([
                    "-preset".into(),
                    "veryfast".into(),
                    "-global_quality".into(),
                    crf.to_string(),
                ]);
            }
            "h264_amf" => {
                args.extend([
                    "-quality".into(),
                    "balanced".into(),
                    "-rc".into(),
                    "cqp".into(),
                    "-qp_i".into(),
                    crf.to_string(),
                    "-qp_p".into(),
                    crf.to_string(),
                ]);
            }
            _ => {
                args.extend([
                    "-preset".into(),
                    "veryfast".into(),
                    "-crf".into(),
                    crf.to_string(),
                ]);
            }
        }

        args.extend([
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-t".into(),
            format!("{:.3}", duration_sec),
            "-movflags".into(),
            "+faststart".into(),
            output_path.to_string_lossy().to_string(),
        ]);

        let mut child = ProcessCommand::new("ffmpeg")
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("failed to launch ffmpeg for export: {}", e))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "failed to open ffmpeg stdin".to_string())?;

        // Drain stderr continuously on a helper thread so the OS pipe never fills and deadlocks
        let stderr_reader = child.stderr.take().map(|mut pipe| {
            std::thread::spawn(move || {
                let mut tail: Vec<u8> = Vec::new();
                let mut chunk = [0u8; 2048];
                while let Ok(n) = pipe.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    tail.extend_from_slice(&chunk[..n]);
                    if tail.len() > 2048 {
                        let drop_n = tail.len() - 2048;
                        tail.drain(..drop_n);
                    }
                }
                String::from_utf8_lossy(&tail).to_string()
            })
        });

        let job_id = format!("exp_{}", Uuid::new_v4().simple());
        let expected_frame_bytes = (width as usize) * (height as usize) * 4;

        self.jobs.lock().unwrap().insert(
            job_id.clone(),
            ActiveExportJob {
                output_path,
                expected_frame_bytes,
                frames_written: 0,
                encoder: chosen_enc.to_string(),
                child,
                stdin: Some(stdin),
                stderr_reader,
            },
        );

        Ok(StartExportResponse {
            job_id,
            output_path: req.output_path,
            width,
            height,
            fps,
            total_frames,
            duration_sec,
            encoder: chosen_enc.to_string(),
        })
    }

    pub fn write_frame(&self, job_id: &str, rgba: &[u8]) -> Result<u64, String> {
        let mut guard = self.jobs.lock().unwrap();
        let job = guard
            .get_mut(job_id)
            .ok_or_else(|| format!("export job not found: {}", job_id))?;

        if rgba.is_empty() || rgba.len() % job.expected_frame_bytes != 0 {
            return Err(format!(
                "invalid RGBA frame batch size: got {}, expected multiple of {}",
                rgba.len(),
                job.expected_frame_bytes
            ));
        }
        let batch_frames = (rgba.len() / job.expected_frame_bytes) as u64;

        let stdin = job
            .stdin
            .as_mut()
            .ok_or_else(|| "export stdin already closed".to_string())?;
        stdin
            .write_all(rgba)
            .map_err(|e| format!("failed writing frame to ffmpeg: {}", e))?;
        job.frames_written += batch_frames;
        Ok(job.frames_written)
    }

    pub fn finish_job(&self, job_id: &str) -> Result<FinishExportResponse, String> {
        let mut job = self
            .jobs
            .lock()
            .unwrap()
            .remove(job_id)
            .ok_or_else(|| format!("export job not found: {}", job_id))?;

        // Drop stdin to signal EOF to ffmpeg
        drop(job.stdin.take());

        let status = job
            .child
            .wait()
            .map_err(|e| format!("failed waiting for ffmpeg exit: {}", e))?;
        let stderr_tail = job
            .stderr_reader
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        if !status.success() {
            return Err(format!("ffmpeg export failed: {}", stderr_tail.trim()));
        }

        let meta = std::fs::metadata(&job.output_path).map_err(|e| e.to_string())?;
        Ok(FinishExportResponse {
            output_path: job.output_path.to_string_lossy().to_string(),
            size_bytes: meta.len(),
            frames_written: job.frames_written,
            encoder: job.encoder,
        })
    }

    pub fn cancel_job(&self, job_id: &str) {
        if let Some(mut job) = self.jobs.lock().unwrap().remove(job_id) {
            drop(job.stdin.take());
            let _ = job.child.kill();
            let _ = job.child.wait();
            if let Some(h) = job.stderr_reader.take() {
                let _ = h.join();
            }
            let _ = std::fs::remove_file(&job.output_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use acut_core::{ProjectSettings, ProjectState};

    #[test]
    fn raw_rgba_pipe_exports_real_valid_mp4() {
        let tmp = std::env::temp_dir().join(format!("cadence_export_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let out_mp4 = tmp.join("render.mp4");

        let mut state = ProjectState::new(
            "Export Test",
            ProjectSettings {
                width: 320,
                height: 180,
                fps: 15.0,
                background_color: "#000000".into(),
            },
        );
        state.clips.push(acut_core::Clip {
            id: "c1".into(),
            track_id: "track_text_1".into(),
            name: "Title".into(),
            start_sec: 0.0,
            duration_sec: 1.0,
            kind: ClipKind::Text {
                content: "Cadence".into(),
                subtitle: None,
                template_id: None,
                accent_color: None,
                letter_spacing: None,
                font_family: "Inter".into(),
                font_size: 48.0,
                color: "#FFFFFF".into(),
                stroke_color: "#000000".into(),
                stroke_width: 2.0,
                bg_color: None,
                animation: "none".into(),
            },
            transform: Default::default(),
            color: Default::default(),
            chroma_key: Default::default(),
            mask: Default::default(),
            adjustment_masks: Vec::new(),
            transition_out: None,
            keyframes: vec![],
        });

        let mgr = ExportManager::default();
        let started = mgr
            .start_job(
                &state,
                StartExportRequest {
                    output_path: out_mp4.to_string_lossy().to_string(),
                    width: Some(320),
                    height: Some(180),
                    fps: Some(15.0),
                    crf: Some(23),
                },
            )
            .expect("start_job failed");

        let frame_bytes = vec![128u8; 320 * 180 * 4];
        for _ in 0..started.total_frames {
            mgr.write_frame(&started.job_id, &frame_bytes)
                .expect("write_frame failed");
        }

        let finished = mgr.finish_job(&started.job_id).expect("finish_job failed");
        assert!(finished.size_bytes > 1000);
        let probed = acut_core::probe_media(&out_mp4).expect("exported mp4 must be valid");
        assert_eq!(probed.width, 320);
        assert_eq!(probed.height, 180);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
