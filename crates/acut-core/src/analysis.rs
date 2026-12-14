use crate::media::MediaError;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::Path;
use std::process::{Command as ProcessCommand, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SilenceSpan {
    pub start_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeRange {
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SilenceAnalysis {
    pub silences: Vec<SilenceSpan>,
    pub speech_segments: Vec<TimeRange>,
    pub total_silence_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneAnalysis {
    pub cuts: Vec<f64>,
    pub threshold: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeatAnalysis {
    pub beats: Vec<f64>,
    pub estimated_bpm: Option<f64>,
    pub count: usize,
}

/// Decodes mono f32le PCM at `sample_rate` Hz using FFmpeg.
fn decode_mono_pcm_f32(path: &Path, sample_rate: u32) -> Result<Vec<f32>, MediaError> {
    if !path.exists() {
        return Err(MediaError::FileNotFound(path.display().to_string()));
    }
    let output = ProcessCommand::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(path)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            &sample_rate.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    let bytes = output.stdout;
    let count = bytes.len() / 4;
    let mut samples = Vec::with_capacity(count);
    for chunk in bytes.chunks_exact(4) {
        let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        samples.push(if v.is_finite() { v } else { 0.0 });
    }
    Ok(samples)
}

/// Streams mono f32le PCM in 64KB chunks (near-zero RAM overhead) to extract a normalized
/// peak waveform envelope (`0.0..=1.0`) for timeline rendering.
pub fn extract_audio_waveform(
    path: impl AsRef<Path>,
    num_bins: usize,
) -> Result<Vec<f32>, MediaError> {
    extract_audio_waveform_cancellable(path, num_bins, None)
}

/// Cancellable streaming audio waveform extractor.
pub fn extract_audio_waveform_cancellable(
    path: impl AsRef<Path>,
    num_bins: usize,
    cancel: Option<&AtomicBool>,
) -> Result<Vec<f32>, MediaError> {
    let p = path.as_ref();
    if !p.exists() {
        return Err(MediaError::FileNotFound(p.display().to_string()));
    }
    let bins = num_bins.clamp(16, 1024);

    let mut child = ProcessCommand::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(p)
        .args(["-vn", "-ac", "1", "-ar", "4000", "-f", "f32le", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| MediaError::FfmpegFailed("failed to capture ffmpeg stdout".into()))?;

    // Stream blocks of 1000 samples (0.25s) into compact block peaks, then downsample to `bins`.
    const BLOCK_SAMPLES: usize = 1000;
    let mut block_peaks: Vec<f32> = Vec::with_capacity(2048);
    let mut cur_peak = 0.0_f32;
    let mut cur_count = 0usize;
    let mut buf = [0u8; 65536];
    let mut leftover: Vec<u8> = Vec::with_capacity(4);

    loop {
        if cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(MediaError::FfmpegFailed("cancelled".into()));
        }
        let n = stdout.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let mut combined_slice_offset = 0usize;
        if !leftover.is_empty() {
            let need = 4 - leftover.len();
            if n < need {
                leftover.extend_from_slice(&buf[..n]);
                continue;
            }
            leftover.extend_from_slice(&buf[..need]);
            let v = f32::from_le_bytes([leftover[0], leftover[1], leftover[2], leftover[3]]);
            let a = if v.is_finite() { v.abs() } else { 0.0 };
            if a > cur_peak {
                cur_peak = a;
            }
            cur_count += 1;
            if cur_count >= BLOCK_SAMPLES {
                block_peaks.push(cur_peak);
                cur_peak = 0.0;
                cur_count = 0;
            }
            leftover.clear();
            combined_slice_offset = need;
        }

        let rem = &buf[combined_slice_offset..n];
        let full_chunks = rem.len() / 4;
        for chunk in rem[..full_chunks * 4].chunks_exact(4) {
            let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            let a = if v.is_finite() { v.abs() } else { 0.0 };
            if a > cur_peak {
                cur_peak = a;
            }
            cur_count += 1;
            if cur_count >= BLOCK_SAMPLES {
                block_peaks.push(cur_peak);
                cur_peak = 0.0;
                cur_count = 0;
            }
        }
        leftover.extend_from_slice(&rem[full_chunks * 4..]);
    }
    if cur_count > 0 {
        block_peaks.push(cur_peak);
    }
    let _ = child.wait();

    if block_peaks.is_empty() {
        return Ok(Vec::new());
    }

    let mut peaks = vec![0.0_f32; bins];
    let ratio = block_peaks.len() as f64 / bins as f64;
    let mut global_max = 0.0001_f32;
    for (i, slot) in peaks.iter_mut().enumerate() {
        let lo = ((i as f64) * ratio).floor() as usize;
        let hi = (((i + 1) as f64) * ratio)
            .ceil()
            .min(block_peaks.len() as f64) as usize;
        let mut m = 0.0_f32;
        for &v in &block_peaks[lo.min(block_peaks.len() - 1)..hi.max(lo + 1).min(block_peaks.len())] {
            if v > m {
                m = v;
            }
        }
        *slot = m;
        if m > global_max {
            global_max = m;
        }
    }
    for p in &mut peaks {
        *p = (*p / global_max).clamp(0.0, 1.0);
    }
    Ok(peaks)
}

fn parse_after_key(line: &str, key: &str) -> Option<f64> {
    let idx = line.find(key)?;
    let rest = &line[idx + key.len()..];
    let token = rest
        .trim_start()
        .split(|c: char| c.is_whitespace() || c == '|')
        .next()?;
    token.parse::<f64>().ok()
}

/// Runs FFmpeg `silencedetect` and returns both silence spans and remaining speech segments.
pub fn detect_silences(
    path: impl AsRef<Path>,
    noise_db: f64,
    min_duration_sec: f64,
    total_duration_sec: Option<f64>,
) -> Result<SilenceAnalysis, MediaError> {
    let p = path.as_ref();
    if !p.exists() {
        return Err(MediaError::FileNotFound(p.display().to_string()));
    }

    let db = noise_db.clamp(-80.0, -5.0);
    let min_d = min_duration_sec.clamp(0.1, 30.0);
    let filter = format!("silencedetect=noise={:.1}dB:d={:.3}", db, min_d);

    let output = ProcessCommand::new("ffmpeg")
        .args(["-i"])
        .arg(p)
        .args(["-vn", "-af", &filter, "-f", "null", "-"])
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut silences = Vec::new();
    let mut open_start: Option<f64> = None;

    for line in stderr.lines() {
        if let Some(st) = parse_after_key(line, "silence_start:") {
            open_start = Some(st.max(0.0));
        }
        if let Some(en) = parse_after_key(line, "silence_end:") {
            let dur = parse_after_key(line, "silence_duration:")
                .unwrap_or_else(|| open_start.map(|s| (en - s).max(0.0)).unwrap_or(0.0));
            let st = open_start.take().unwrap_or((en - dur).max(0.0));
            if dur >= 0.05 {
                silences.push(SilenceSpan {
                    start_sec: (st * 1000.0).round() / 1000.0,
                    end_sec: (en * 1000.0).round() / 1000.0,
                    duration_sec: (dur * 1000.0).round() / 1000.0,
                });
            }
        }
    }

    if let Some(st) = open_start {
        if let Some(total) = total_duration_sec {
            let dur = (total - st).max(0.0);
            if dur >= min_d * 0.5 {
                silences.push(SilenceSpan {
                    start_sec: (st * 1000.0).round() / 1000.0,
                    end_sec: (total * 1000.0).round() / 1000.0,
                    duration_sec: (dur * 1000.0).round() / 1000.0,
                });
            }
        }
    }

    let total_dur = total_duration_sec.unwrap_or_else(|| {
        silences
            .last()
            .map(|s| s.end_sec)
            .unwrap_or(0.0)
    });

    // Build complementary non-silent speech segments
    let mut speech_segments = Vec::new();
    let mut cursor = 0.0_f64;
    for s in &silences {
        if s.start_sec - cursor > 0.08 {
            speech_segments.push(TimeRange {
                start_sec: (cursor * 1000.0).round() / 1000.0,
                end_sec: (s.start_sec * 1000.0).round() / 1000.0,
            });
        }
        cursor = cursor.max(s.end_sec);
    }
    if total_dur - cursor > 0.08 {
        speech_segments.push(TimeRange {
            start_sec: (cursor * 1000.0).round() / 1000.0,
            end_sec: (total_dur * 1000.0).round() / 1000.0,
        });
    }

    let total_silence_sec = silences.iter().map(|s| s.duration_sec).sum();
    Ok(SilenceAnalysis {
        silences,
        speech_segments,
        total_silence_sec,
    })
}

/// Detects visual scene cuts via FFmpeg `select='gt(scene,threshold)',showinfo`.
pub fn detect_scenes(path: impl AsRef<Path>, threshold: f64) -> Result<SceneAnalysis, MediaError> {
    let p = path.as_ref();
    if !p.exists() {
        return Err(MediaError::FileNotFound(p.display().to_string()));
    }

    let thresh = threshold.clamp(0.05, 0.95);
    let filter = format!("select='gt(scene,{:.3})',showinfo", thresh);

    // `-fps_mode` replaces the legacy `-vsync` flag (removed in newer FFmpeg releases).
    let output = ProcessCommand::new("ffmpeg")
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(p)
        .args(["-an", "-vf", &filter, "-fps_mode", "vfr", "-f", "null", "-"])
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(MediaError::FfmpegFailed(format!(
            "scene detection failed: {}",
            stderr.lines().rev().take(4).collect::<Vec<_>>().join(" | ")
        )));
    }
    let mut cuts: Vec<f64> = Vec::new();
    for line in stderr.lines() {
        if !line.contains("pts_time:") {
            continue;
        }
        if let Some(t) = parse_after_key(line, "pts_time:") {
            if t > 0.05 && cuts.last().map(|&prev| t - prev > 0.15).unwrap_or(true) {
                cuts.push((t * 1000.0).round() / 1000.0);
            }
        }
    }

    Ok(SceneAnalysis {
        cuts,
        threshold: thresh,
    })
}

/// Detects percussive/musical beat onsets from PCM audio energy flux and estimates BPM.
pub fn detect_beats(
    path: impl AsRef<Path>,
    min_interval_sec: f64,
    sensitivity: f64,
) -> Result<BeatAnalysis, MediaError> {
    const SAMPLE_RATE: u32 = 22050;
    const HOP: usize = 512;

    let samples = decode_mono_pcm_f32(path.as_ref(), SAMPLE_RATE)?;
    if samples.len() < HOP * 4 {
        return Ok(BeatAnalysis {
            beats: Vec::new(),
            estimated_bpm: None,
            count: 0,
        });
    }

    let num_frames = samples.len() / HOP;
    let mut energies = Vec::with_capacity(num_frames);
    for f in 0..num_frames {
        let slice = &samples[f * HOP..(f + 1) * HOP];
        let sum_sq: f32 = slice.iter().map(|s| s * s).sum();
        energies.push((sum_sq / HOP as f32).sqrt());
    }

    // Positive onset flux
    let mut flux = vec![0.0_f32; num_frames];
    let mut max_flux = 0.0_f32;
    for i in 1..num_frames {
        let diff = (energies[i] - energies[i - 1]).max(0.0);
        flux[i] = diff;
        if diff > max_flux {
            max_flux = diff;
        }
    }

    if max_flux <= 1e-5 {
        return Ok(BeatAnalysis {
            beats: Vec::new(),
            estimated_bpm: None,
            count: 0,
        });
    }

    let hop_sec = HOP as f64 / SAMPLE_RATE as f64;
    let min_gap = min_interval_sec.clamp(0.12, 2.0);
    // Higher sensitivity (0.1..=1.0) lowers the multiplier threshold
    let mult = 2.6 - sensitivity.clamp(0.1, 1.0) as f32 * 1.3;
    let floor = max_flux * 0.14;
    let win = 16usize;

    let mut beats: Vec<f64> = Vec::new();
    for i in 1..num_frames.saturating_sub(1) {
        let v = flux[i];
        if v < floor || v < flux[i - 1] || v < flux[i + 1] {
            continue;
        }
        let lo = i.saturating_sub(win);
        let hi = (i + win + 1).min(num_frames);
        let local_mean: f32 = flux[lo..hi].iter().sum::<f32>() / (hi - lo) as f32;
        if v > local_mean * mult {
            let t = i as f64 * hop_sec;
            if beats.last().map(|&prev| t - prev >= min_gap).unwrap_or(true) {
                beats.push((t * 1000.0).round() / 1000.0);
            }
        }
    }

    let estimated_bpm = if beats.len() >= 3 {
        let mut intervals: Vec<f64> = beats
            .windows(2)
            .map(|w| w[1] - w[0])
            .filter(|&d| d >= 0.2 && d <= 2.0)
            .collect();
        if !intervals.is_empty() {
            intervals.sort_by(|a, b| a.total_cmp(b));
            let median = intervals[intervals.len() / 2];
            let mut bpm = 60.0 / median;
            while bpm < 65.0 {
                bpm *= 2.0;
            }
            while bpm > 185.0 {
                bpm /= 2.0;
            }
            Some((bpm * 10.0).round() / 10.0)
        } else {
            None
        }
    } else {
        None
    };

    let count = beats.len();
    Ok(BeatAnalysis {
        beats,
        estimated_bpm,
        count,
    })
}

/// Extracts a single resized JPEG frame at `time_sec` and returns standard Base64 bytes.
pub fn extract_frame_jpeg_base64(
    source_path: impl AsRef<Path>,
    time_sec: f64,
    max_width: u32,
) -> Result<String, MediaError> {
    let src = source_path.as_ref();
    if !src.exists() {
        return Err(MediaError::FileNotFound(src.display().to_string()));
    }
    let w = max_width.clamp(160, 1920);
    let scale_filter = format!("scale='min({},iw)':-2", w);

    let output = ProcessCommand::new("ffmpeg")
        .args(["-v", "error", "-ss", &format!("{:.3}", time_sec.max(0.0)), "-i"])
        .arg(src)
        .args([
            "-frames:v",
            "1",
            "-vf",
            &scale_filter,
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "5",
            "pipe:1",
        ])
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() || output.stdout.is_empty() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    Ok(encode_base64(&output.stdout))
}

/// Renders a compact single-image contact sheet (default 3x3 grid) spanning a media file
/// so AI agents can understand the full visual arc of a video in 1 vision call.
pub fn extract_storyboard_jpeg_base64(
    source_path: impl AsRef<Path>,
    duration_sec: f64,
    cols: u32,
    rows: u32,
    tile_width: u32,
) -> Result<(String, Vec<f64>), MediaError> {
    let src = source_path.as_ref();
    if !src.exists() {
        return Err(MediaError::FileNotFound(src.display().to_string()));
    }
    let c = cols.clamp(2, 4);
    let r = rows.clamp(2, 4);
    let count = (c * r) as usize;
    let tw = tile_width.clamp(128, 320);
    let dur = duration_sec.max(0.5);
    let fps = (count as f64 / dur).max(0.02);

    let filter = format!("fps={:.5},scale={}:-2,tile={}x{}", fps, tw, c, r);
    let output = ProcessCommand::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(src)
        .args([
            "-frames:v",
            "1",
            "-vf",
            &filter,
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "6",
            "pipe:1",
        ])
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() || output.stdout.is_empty() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    let step = dur / count as f64;
    let timestamps: Vec<f64> = (0..count)
        .map(|i| (((i as f64 + 0.5) * step) * 100.0).round() / 100.0)
        .collect();
    Ok((encode_base64(&output.stdout), timestamps))
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn real_ffmpeg_waveform_silence_beats_and_scenes() {
        let tmp = std::env::temp_dir().join(format!("cadence_analysis_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let sample = tmp.join("analysis_sample.mp4");

        // Create a 3.0s video with:
        // - Visual scene cut at 1.5s (black -> white for unambiguous luma delta across FFmpeg builds)
        // - Audio: 0.7s tone (440Hz), 1.0s complete silence, 1.3s tone (880Hz)
        let status = ProcessCommand::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=320x180:d=1.5:r=24",
                "-f",
                "lavfi",
                "-i",
                "color=c=white:s=320x180:d=1.5:r=24",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=0.7",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=44100:cl=mono:d=1.0",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:duration=1.3",
                "-filter_complex",
                "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a][4:a]concat=n=3:v=0:a=1[a]",
                "-map",
                "[v]",
                "-map",
                "[a]",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-c:a",
                "aac",
            ])
            .arg(&sample)
            .output()
            .expect("ffmpeg must be available");
        assert!(
            status.status.success(),
            "ffmpeg synthesis failed: {}",
            String::from_utf8_lossy(&status.stderr)
        );

        // 1. Waveform peaks
        let peaks = extract_audio_waveform(&sample, 60).expect("waveform failed");
        assert_eq!(peaks.len(), 60);
        assert!(peaks[5] > 0.3, "expected audible start tone");
        assert!(peaks[22] < 0.15, "expected silent middle gap, got {}", peaks[22]);
        assert!(peaks[45] > 0.3, "expected audible ending tone");

        // 2. Silence detection
        let sil = detect_silences(&sample, -35.0, 0.4, Some(3.0)).expect("silence failed");
        assert!(!sil.silences.is_empty(), "expected at least one silence span");
        assert!(
            sil.silences[0].duration_sec >= 0.7,
            "expected ~1s silence, got {:?}",
            sil.silences
        );
        assert!(sil.speech_segments.len() >= 2);

        // 3. Scene cut detection
        let scenes = detect_scenes(&sample, 0.3).expect("scene detect failed");
        assert!(
            scenes.cuts.iter().any(|&t| (t - 1.5).abs() < 0.25),
            "expected scene cut near 1.5s, got {:?}",
            scenes.cuts
        );

        // 4. Beat onset detection
        let beats = detect_beats(&sample, 0.2, 0.75).expect("beat detect failed");
        assert!(beats.count >= 1, "expected onset detection on second tone burst");

        // 5. Base64 JPEG extraction
        let b64 = extract_frame_jpeg_base64(&sample, 1.8, 320).expect("frame b64 failed");
        assert!(b64.len() > 200);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
