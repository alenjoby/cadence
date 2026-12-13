use crate::model::{MediaAsset, MediaKind};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::Command as ProcessCommand;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("file does not exist: {0}")]
    FileNotFound(String),
    #[error("ffprobe failed: {0}")]
    FfprobeFailed(String),
    #[error("ffmpeg failed: {0}")]
    FfmpegFailed(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json parse error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    #[serde(default)]
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

fn parse_fraction(s: &str) -> Option<f64> {
    let mut parts = s.split('/');
    let num: f64 = parts.next()?.parse().ok()?;
    let den: f64 = parts.next().unwrap_or("1").parse().ok()?;
    if den > 0.0 && num > 0.0 {
        Some(num / den)
    } else {
        None
    }
}

fn is_image_extension(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "bmp" | "gif" | "avif")
}

/// Probes any local video, image, or audio file using real `ffprobe`.
pub fn probe_media(path: impl AsRef<Path>) -> Result<MediaAsset, MediaError> {
    let path_ref = path.as_ref();
    if !path_ref.exists() {
        return Err(MediaError::FileNotFound(path_ref.display().to_string()));
    }

    let output = ProcessCommand::new("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path_ref)
        .output()
        .map_err(|e| MediaError::FfprobeFailed(format!("could not spawn ffprobe: {}", e)))?;

    if !output.status.success() {
        return Err(MediaError::FfprobeFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)?;
    let video_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"));
    let audio_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let image_ext = is_image_extension(path_ref);
    let kind = if image_ext
        || video_stream
            .and_then(|s| s.codec_name.as_deref())
            .map(|c| matches!(c, "mjpeg" | "png" | "webp" | "bmp" | "gif"))
            .unwrap_or(false)
            && audio_stream.is_none()
            && parsed
                .format
                .as_ref()
                .and_then(|f| f.duration.as_deref())
                .and_then(|d| d.parse::<f64>().ok())
                .unwrap_or(0.0)
                < 0.1
    {
        MediaKind::Image
    } else if video_stream.is_some() {
        MediaKind::Video
    } else {
        MediaKind::Audio
    };

    let format_dur = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .and_then(|s| s.parse::<f64>().ok());
    let stream_dur = video_stream
        .or(audio_stream)
        .and_then(|s| s.duration.as_deref())
        .and_then(|s| s.parse::<f64>().ok());

    let duration_sec = match kind {
        MediaKind::Image => 4.0,
        _ => format_dur.or(stream_dur).unwrap_or(5.0).max(0.1),
    };

    let width = video_stream.and_then(|s| s.width).unwrap_or(0);
    let height = video_stream.and_then(|s| s.height).unwrap_or(0);
    let fps = video_stream
        .and_then(|s| {
            s.avg_frame_rate
                .as_deref()
                .and_then(parse_fraction)
                .or_else(|| s.r_frame_rate.as_deref().and_then(parse_fraction))
        })
        .unwrap_or(30.0)
        .clamp(1.0, 240.0);

    let name = path_ref
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Media")
        .to_string();

    let video_codec = video_stream.and_then(|s| s.codec_name.clone());
    let audio_codec = audio_stream.and_then(|s| s.codec_name.clone());

    let mut asset = MediaAsset {
        id: format!("asset_{}", Uuid::new_v4().simple()),
        path: path_ref.to_string_lossy().to_string(),
        name,
        kind,
        duration_sec,
        width,
        height,
        fps,
        has_audio: audio_stream.is_some(),
        video_codec,
        audio_codec,
        thumbnail_path: None,
        proxy_path: None,
        proxy_ready: kind != MediaKind::Video,
        waveform_peaks: Vec::new(),
    };

    // Long web-native MP4/WebM videos (movies > 3 min) stream directly via HTTP 206 byte ranges
    // with zero transcode wait or multi-GB temp file bloat.
    if asset.kind == MediaKind::Video && asset.duration_sec > 180.0 && is_web_native_video(&asset) {
        asset.proxy_ready = true;
    }

    Ok(asset)
}

/// Checks whether a video file can be played directly by WebView2/Chromium over HTTP 206
/// without container remuxing or codec transcoding.
pub fn is_web_native_video(asset: &MediaAsset) -> bool {
    let ext = Path::new(&asset.path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let container_ok = matches!(ext.as_str(), "mp4" | "m4v" | "webm");
    let vcodec_ok = asset
        .video_codec
        .as_deref()
        .map(|c| matches!(c.to_ascii_lowercase().as_str(), "h264" | "vp8" | "vp9" | "av1"))
        .unwrap_or(false);
    let acodec_ok = !asset.has_audio
        || asset
            .audio_codec
            .as_deref()
            .map(|c| matches!(c.to_ascii_lowercase().as_str(), "aac" | "mp3" | "opus" | "vorbis"))
            .unwrap_or(false);
    container_ok && vcodec_ok && acodec_ok
}

/// Extracts a lightweight 320px JPEG thumbnail in ~50ms using fast keyframe pre-seek (`-ss` before `-i`).
pub fn generate_thumbnail(
    source_path: impl AsRef<Path>,
    out_dir: impl AsRef<Path>,
    asset_id: &str,
    duration_sec: f64,
) -> Result<PathBuf, MediaError> {
    let src = source_path.as_ref();
    if !src.exists() {
        return Err(MediaError::FileNotFound(src.display().to_string()));
    }
    std::fs::create_dir_all(out_dir.as_ref())?;
    let out_path = out_dir.as_ref().join(format!("{}_thumb.jpg", asset_id));
    let seek_sec = (duration_sec * 0.1).clamp(0.0, 2.0);

    let output = ProcessCommand::new("ffmpeg")
        .args(["-y", "-ss", &format!("{:.2}", seek_sec), "-i"])
        .arg(src)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale='min(320,iw)':-2:flags=fast_bilinear",
            "-q:v",
            "5",
        ])
        .arg(&out_path)
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }
    Ok(out_path)
}

/// Generates a fast, storage-safe scrub proxy or instant stream-copy remux:
/// - Short clips (<= 3 min): fast `-g 15` 720px H.264 proxy for snappy scrubbing
/// - Long movies (> 3 min) with H.264 in MKV/AVI/MOV: instant `-c:v copy` remux to MP4 (seconds, not 20 min)
/// - Long movies with non-web codecs (e.g. HEVC): lightweight `-g 30` ultrafast proxy
pub fn generate_scrub_proxy_smart(
    asset: &MediaAsset,
    proxy_dir: impl AsRef<Path>,
) -> Result<Option<PathBuf>, MediaError> {
    let src = Path::new(&asset.path);
    if !src.exists() {
        return Err(MediaError::FileNotFound(src.display().to_string()));
    }

    // Long web-native videos stream directly over HTTP 206 with zero temp bloat
    if asset.duration_sec > 180.0 && is_web_native_video(asset) {
        return Ok(None);
    }

    std::fs::create_dir_all(proxy_dir.as_ref())?;
    let out_path = proxy_dir.as_ref().join(format!("{}_proxy.mp4", asset.id));

    let vcodec = asset
        .video_codec
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();

    // Long H.264 MKV/AVI/MOV -> ultra-fast stream-copy remux to MP4 (+faststart)
    if asset.duration_sec > 180.0 && vcodec == "h264" {
        let mut args = vec!["-y", "-i"];
        let mut cmd = ProcessCommand::new("ffmpeg");
        cmd.args(&args).arg(src).args(["-c:v", "copy"]);
        if asset.has_audio {
            let ac = asset.audio_codec.as_deref().unwrap_or("").to_ascii_lowercase();
            if ac == "aac" || ac == "mp3" {
                cmd.args(["-c:a", "copy"]);
            } else {
                cmd.args(["-c:a", "aac", "-b:a", "160k"]);
            }
        } else {
            cmd.arg("-an");
        }
        args.clear();
        let output = cmd
            .args(["-movflags", "+faststart"])
            .arg(&out_path)
            .output()
            .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

        if output.status.success() {
            return Ok(Some(out_path));
        }
        // If stream copy fails on quirky container timestamps, fall through to fast transcode
    }

    let gop = if asset.duration_sec > 180.0 { "30" } else { "15" };
    let scale = if asset.duration_sec > 180.0 {
        "scale='min(854,iw)':-2:flags=fast_bilinear"
    } else {
        "scale='min(720,iw)':-2:flags=fast_bilinear"
    };

    let output = ProcessCommand::new("ffmpeg")
        .args(["-y", "-i"])
        .arg(src)
        .args([
            "-vf",
            scale,
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "fastdecode",
            "-crf",
            "26",
            "-g",
            gop,
            "-pix_fmt",
            "yuv420p",
            "-an",
            "-movflags",
            "+faststart",
        ])
        .arg(&out_path)
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    Ok(Some(out_path))
}

/// Generates a lightweight H.264 scrub proxy for short clips.
pub fn generate_scrub_proxy(
    source_path: impl AsRef<Path>,
    proxy_dir: impl AsRef<Path>,
    asset_id: &str,
) -> Result<PathBuf, MediaError> {
    let src = source_path.as_ref();
    if !src.exists() {
        return Err(MediaError::FileNotFound(src.display().to_string()));
    }
    std::fs::create_dir_all(proxy_dir.as_ref())?;
    let out_path = proxy_dir.as_ref().join(format!("{}_proxy.mp4", asset_id));

    let output = ProcessCommand::new("ffmpeg")
        .args(["-y", "-i"])
        .arg(src)
        .args([
            "-vf",
            "scale='min(720,iw)':-2:flags=fast_bilinear",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "fastdecode",
            "-crf",
            "25",
            "-g",
            "15",
            "-pix_fmt",
            "yuv420p",
            "-an",
            "-movflags",
            "+faststart",
        ])
        .arg(&out_path)
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    Ok(out_path)
}

/// Extracts a single JPEG frame at `time_sec` for thumbnails or AI frame inspection.
pub fn extract_frame_jpeg(
    source_path: impl AsRef<Path>,
    time_sec: f64,
    out_path: impl AsRef<Path>,
) -> Result<(), MediaError> {
    let output = ProcessCommand::new("ffmpeg")
        .args(["-y", "-ss", &format!("{:.3}", time_sec.max(0.0)), "-i"])
        .arg(source_path.as_ref())
        .args(["-frames:v", "1", "-q:v", "4"])
        .arg(out_path.as_ref())
        .output()
        .map_err(|e| MediaError::FfmpegFailed(format!("could not spawn ffmpeg: {}", e)))?;

    if !output.status.success() {
        return Err(MediaError::FfmpegFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }
    Ok(())
}

/// Detects FFmpeg/FFprobe availability on the current machine.
pub fn ffmpeg_versions() -> (Option<String>, Option<String>) {
    let ff = ProcessCommand::new("ffmpeg")
        .arg("-version")
        .output()
        .ok()
        .and_then(|o| {
            String::from_utf8(o.stdout)
                .ok()
                .and_then(|s| s.lines().next().map(|l| l.to_string()))
        });
    let fp = ProcessCommand::new("ffprobe")
        .arg("-version")
        .output()
        .ok()
        .and_then(|o| {
            String::from_utf8(o.stdout)
                .ok()
                .and_then(|s| s.lines().next().map(|l| l.to_string()))
        });
    (ff, fp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_ffmpeg_probe_and_all_keyframe_proxy_generation() {
        let tmp = std::env::temp_dir().join(format!("acut_media_test_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let sample_mp4 = tmp.join("sample.mp4");

        // Synthesize a tiny real 1.5s 640x360 video with stereo audio via ffmpeg
        let status = ProcessCommand::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=1.5:size=640x360:rate=30",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1.5",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(&sample_mp4)
            .output()
            .expect("ffmpeg must be available");
        assert!(status.status.success(), "ffmpeg sample generation failed");

        let asset = probe_media(&sample_mp4).expect("probe_media failed");
        assert_eq!(asset.kind, MediaKind::Video);
        assert_eq!(asset.width, 640);
        assert_eq!(asset.height, 360);
        assert!(asset.has_audio);
        assert!(asset.duration_sec >= 1.2);

        let proxy = generate_scrub_proxy(&sample_mp4, tmp.join("proxies"), &asset.id)
            .expect("generate_scrub_proxy failed");
        assert!(proxy.exists());

        let frame_jpg = tmp.join("frame.jpg");
        extract_frame_jpeg(&proxy, 0.5, &frame_jpg).expect("extract_frame_jpeg failed");
        assert!(frame_jpg.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}

