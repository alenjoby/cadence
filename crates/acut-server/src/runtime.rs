use crate::export::{ExportManager, FinishExportResponse};
use crate::sfx::{ensure_builtin_sfx_wav, find_sfx_info};
use acut_core::{
    average_ramp_speed, detect_beats, detect_scenes, detect_silences,
    extract_audio_waveform_cancellable, extract_frame_jpeg_base64, extract_storyboard_jpeg_base64,
    generate_scrub_proxy_smart_cancellable, generate_thumbnail_cancellable, is_web_native_video,
    probe_media, ActionLogEntry, Actor, BeatAnalysis, ClipKind, Command, CoreError, DispatchResult,
    DuckRegion, EditorEngine, MediaAsset, MediaKind, ProjectState, SceneAnalysis, SilenceAnalysis,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::{broadcast, oneshot};
use tokio::task::JoinHandle;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StateEnvelope {
    pub state: ProjectState,
    pub can_undo: bool,
    pub can_redo: bool,
    pub can_undo_ai: bool,
    pub action_log: Vec<ActionLogEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrameScopes {
    pub avg_luma: f64,
    pub hi_clip_pct: f64,
    pub sh_crush_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectedFrame {
    pub source: String,
    pub time_sec: f64,
    pub mime_type: String,
    pub base64_jpeg: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scopes: Option<FrameScopes>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryboardSheet {
    pub asset_id: String,
    pub asset_name: String,
    pub duration_sec: f64,
    pub cols: u32,
    pub rows: u32,
    pub timestamps: Vec<f64>,
    pub mime_type: String,
    pub base64_jpeg: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum EngineEvent {
    StateChanged {
        actor: Actor,
        summary: String,
        envelope: StateEnvelope,
    },
    ProxyReady {
        asset_id: String,
        proxy_path: String,
    },
    CaptureFrameRequest {
        request_id: String,
        time_sec: f64,
        max_width: u32,
    },
    ExportProjectRequest {
        request_id: String,
        output_path: String,
        width: u32,
        height: u32,
        fps: f64,
        crf: u8,
    },
    AiProgress {
        phase: String,
        message: String,
        #[serde(default)]
        tool: Option<String>,
        #[serde(default)]
        ok: Option<bool>,
        #[serde(default)]
        target_sec: Option<f64>,
        #[serde(default)]
        target_clip_id: Option<String>,
    },
}

type FrameWaiterMap =
    Arc<Mutex<HashMap<String, oneshot::Sender<Result<(String, Option<FrameScopes>), String>>>>>;
type ExportWaiterMap =
    Arc<Mutex<HashMap<String, oneshot::Sender<Result<FinishExportResponse, String>>>>>;

struct AssetJobEntry {
    cancel: Arc<AtomicBool>,
    handles: Vec<JoinHandle<()>>,
}
type AssetJobMap = Arc<Mutex<HashMap<String, AssetJobEntry>>>;

#[derive(Clone)]
pub struct AppRuntime {
    engine: Arc<RwLock<EditorEngine>>,
    events: broadcast::Sender<EngineEvent>,
    proxy_dir: PathBuf,
    export_manager: ExportManager,
    frame_waiters: FrameWaiterMap,
    export_waiters: ExportWaiterMap,
    bg_jobs: AssetJobMap,
}

impl AppRuntime {
    pub fn new(proxy_dir: PathBuf) -> Self {
        let (tx, _) = broadcast::channel(128);
        Self {
            engine: Arc::new(RwLock::new(EditorEngine::default())),
            events: tx,
            proxy_dir,
            export_manager: ExportManager::default(),
            frame_waiters: Arc::new(Mutex::new(HashMap::new())),
            export_waiters: Arc::new(Mutex::new(HashMap::new())),
            bg_jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn get_or_create_cancel(&self, asset_id: &str) -> Arc<AtomicBool> {
        let mut guard = self.bg_jobs.lock().unwrap();
        let entry = guard.entry(asset_id.to_string()).or_insert_with(|| AssetJobEntry {
            cancel: Arc::new(AtomicBool::new(false)),
            handles: Vec::new(),
        });
        entry.cancel.store(false, Ordering::SeqCst);
        entry.cancel.clone()
    }

    fn register_bg_job(&self, asset_id: &str, handle: JoinHandle<()>) {
        let mut guard = self.bg_jobs.lock().unwrap();
        let entry = guard.entry(asset_id.to_string()).or_insert_with(|| AssetJobEntry {
            cancel: Arc::new(AtomicBool::new(false)),
            handles: Vec::new(),
        });
        entry.handles.retain(|h| !h.is_finished());
        entry.handles.push(handle);
    }

    fn has_active_jobs(&self, asset_id: &str) -> bool {
        let mut guard = self.bg_jobs.lock().unwrap();
        if let Some(entry) = guard.get_mut(asset_id) {
            entry.handles.retain(|h| !h.is_finished());
            return !entry.handles.is_empty();
        }
        false
    }

    pub fn cancel_asset_jobs(&self, asset_id: &str) {
        if let Some(entry) = self.bg_jobs.lock().unwrap().remove(asset_id) {
            entry.cancel.store(true, Ordering::SeqCst);
            for h in entry.handles {
                h.abort();
            }
        }
    }

    pub fn cancel_all_asset_jobs(&self) {
        let entries: Vec<AssetJobEntry> = self
            .bg_jobs
            .lock()
            .unwrap()
            .drain()
            .map(|(_, v)| v)
            .collect();
        for entry in entries {
            entry.cancel.store(true, Ordering::SeqCst);
            for h in entry.handles {
                h.abort();
            }
        }
    }

    pub fn export_manager(&self) -> &ExportManager {
        &self.export_manager
    }

    pub fn subscribe(&self) -> broadcast::Receiver<EngineEvent> {
        self.events.subscribe()
    }

    pub fn emit_ai_progress(
        &self,
        phase: &str,
        message: impl Into<String>,
        tool: Option<&str>,
        ok: Option<bool>,
        target_sec: Option<f64>,
        target_clip_id: Option<&str>,
    ) {
        let _ = self.events.send(EngineEvent::AiProgress {
            phase: phase.to_string(),
            message: message.into(),
            tool: tool.map(|s| s.to_string()),
            ok,
            target_sec,
            target_clip_id: target_clip_id.map(|s| s.to_string()),
        });
    }

    pub fn snapshot(&self) -> StateEnvelope {
        let eng = self.engine.read().expect("engine lock poisoned");
        StateEnvelope {
            state: eng.state().clone(),
            can_undo: eng.can_undo(),
            can_redo: eng.can_redo(),
            can_undo_ai: eng.can_undo_ai(),
            action_log: eng.action_log().to_vec(),
        }
    }

    pub fn dispatch(&self, actor: Actor, cmd: Command) -> Result<DispatchResult, CoreError> {
        let is_new_project = matches!(&cmd, Command::NewProject { .. });
        let is_history_jump = matches!(
            &cmd,
            Command::Undo | Command::Redo | Command::UndoLastAiAction
        );
        let cleanup_paths: Option<(String, Option<String>, Option<String>)> =
            if let Command::RemoveAsset { asset_id } = &cmd {
                let eng = self.engine.read().expect("engine lock poisoned");
                eng.state().asset_by_id(asset_id).map(|a| {
                    (
                        a.id.clone(),
                        a.proxy_path.clone(),
                        a.thumbnail_path.clone(),
                    )
                })
            } else {
                None
            };

        let (res, envelope, still_referenced) = {
            let mut eng = self.engine.write().expect("engine lock poisoned");
            let res = eng.dispatch(actor.clone(), cmd)?;
            let still_ref = cleanup_paths
                .as_ref()
                .map(|(aid, _, _)| eng.references_asset(aid))
                .unwrap_or(true);
            let env = StateEnvelope {
                state: eng.state().clone(),
                can_undo: eng.can_undo(),
                can_redo: eng.can_redo(),
                can_undo_ai: eng.can_undo_ai(),
                action_log: eng.action_log().to_vec(),
            };
            (res, env, still_ref)
        };

        if is_new_project {
            self.cancel_all_asset_jobs();
        }

        if let Some((aid, proxy_p, thumb_p)) = cleanup_paths {
            self.cancel_asset_jobs(&aid);
            // Only remove cached temp files if the asset is no longer present in undo/redo history
            if !still_referenced {
                if let Some(p) = proxy_p {
                    let _ = std::fs::remove_file(p);
                }
                if let Some(t) = thumb_p {
                    let _ = std::fs::remove_file(t);
                }
            }
        }

        if is_history_jump {
            self.ensure_all_assets_ready();
        }

        let _ = self.events.send(EngineEvent::StateChanged {
            actor,
            summary: res.summary.clone(),
            envelope,
        });
        Ok(res)
    }

    pub fn save_project(&self, path: &str) -> Result<(), String> {
        let eng = self.engine.read().expect("engine lock poisoned");
        eng.save_to_file(path).map_err(|e| e.to_string())
    }

    pub fn load_project(&self, actor: Actor, path: &str) -> Result<StateEnvelope, String> {
        self.cancel_all_asset_jobs();
        let envelope = {
            let mut eng = self.engine.write().expect("engine lock poisoned");
            eng.load_from_file(path).map_err(|e| e.to_string())?;
            StateEnvelope {
                state: eng.state().clone(),
                can_undo: eng.can_undo(),
                can_redo: eng.can_redo(),
                can_undo_ai: eng.can_undo_ai(),
                action_log: eng.action_log().to_vec(),
            }
        };
        self.ensure_all_assets_ready();
        let _ = self.events.send(EngineEvent::StateChanged {
            actor,
            summary: format!("Loaded project '{}'", envelope.state.name),
            envelope: envelope.clone(),
        });
        Ok(envelope)
    }

    /// Resolves a live WebGL2 frame capture request submitted by the desktop GUI.
    pub fn complete_frame_capture(
        &self,
        request_id: &str,
        result: Result<(String, Option<FrameScopes>), String>,
    ) -> bool {
        if let Some(tx) = self.frame_waiters.lock().unwrap().remove(request_id) {
            let _ = tx.send(result);
            true
        } else {
            false
        }
    }

    pub fn complete_remote_export(
        &self,
        request_id: &str,
        result: Result<FinishExportResponse, String>,
    ) -> bool {
        if let Some(tx) = self.export_waiters.lock().unwrap().remove(request_id) {
            let _ = tx.send(result);
            true
        } else {
            false
        }
    }

    /// Triggers a full 1:1 WebGL2 GPU export through the live connected Cadence GUI window
    /// so AI/MCP agents can render the final MP4 end-to-end without human clicks.
    pub async fn request_frontend_export(
        &self,
        output_path: String,
        width: Option<u32>,
        height: Option<u32>,
        fps: Option<f64>,
        crf: Option<u8>,
    ) -> Result<FinishExportResponse, String> {
        if self.events.receiver_count() == 0 {
            return Err(
                "no live Cadence desktop window connected for GPU export; open Cadence first"
                    .to_string(),
            );
        }
        let st = self.snapshot().state;
        if st.clips.is_empty() {
            return Err("timeline is empty; add clips before exporting".to_string());
        }
        let w = ((width.unwrap_or(st.settings.width).clamp(128, 3840)) / 2) * 2;
        let h = ((height.unwrap_or(st.settings.height).clamp(128, 3840)) / 2) * 2;
        let f = fps.unwrap_or(st.settings.fps).clamp(12.0, 60.0);
        let q = crf.unwrap_or(18).clamp(12, 32);

        let request_id = format!("rexp_{}", Uuid::new_v4().simple());
        let (tx, rx) = oneshot::channel();
        self.export_waiters
            .lock()
            .unwrap()
            .insert(request_id.clone(), tx);

        let _ = self.events.send(EngineEvent::ExportProjectRequest {
            request_id: request_id.clone(),
            output_path,
            width: w,
            height: h,
            fps: f,
            crf: q,
        });

        let waited = tokio::time::timeout(std::time::Duration::from_secs(600), rx).await;
        self.export_waiters.lock().unwrap().remove(&request_id);

        match waited {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("export channel closed unexpectedly".to_string()),
            Err(_) => Err("export timed out after 600s".to_string()),
        }
    }

    /// Captures the exact composited frame at `time_sec` from the live WebGL2 viewport,
    /// falling back gracefully to FFmpeg extraction when running headlessly.
    pub async fn inspect_frame(
        &self,
        time_sec: f64,
        max_width: u32,
    ) -> Result<InspectedFrame, String> {
        let w = max_width.clamp(160, 1920);
        let t = time_sec.max(0.0);

        if self.events.receiver_count() > 0 {
            let request_id = format!("cap_{}", Uuid::new_v4().simple());
            let (tx, rx) = oneshot::channel();
            self.frame_waiters
                .lock()
                .unwrap()
                .insert(request_id.clone(), tx);

            let _ = self.events.send(EngineEvent::CaptureFrameRequest {
                request_id: request_id.clone(),
                time_sec: t,
                max_width: w,
            });

            let waited = tokio::time::timeout(std::time::Duration::from_millis(3500), rx).await;
            self.frame_waiters.lock().unwrap().remove(&request_id);

            if let Ok(Ok(Ok((b64, scopes)))) = waited {
                return Ok(InspectedFrame {
                    source: "webgl_compositor".to_string(),
                    time_sec: t,
                    mime_type: "image/jpeg".to_string(),
                    base64_jpeg: b64,
                    scopes,
                });
            }
        }

        // Headless fallback: locate the top-most active video/image clip at `t`
        let state = self.snapshot().state;
        let candidate = state
            .clips
            .iter()
            .rev()
            .find_map(|clip| {
                if t < clip.start_sec || t > clip.end_sec() {
                    return None;
                }
                if let ClipKind::Media {
                    asset_id,
                    source_start_sec,
                    speed,
                    reversed,
                    ..
                } = &clip.kind
                {
                    let asset = state.asset_by_id(asset_id)?;
                    if asset.kind == MediaKind::Audio {
                        return None;
                    }
                    let local = (t - clip.start_sec).max(0.0);
                    let spd = speed.clamp(0.1, 10.0);
                    let src_t = if *reversed {
                        (source_start_sec + clip.duration_sec * spd - local * spd).max(0.0)
                    } else {
                        (source_start_sec + local * spd).max(0.0)
                    };
                    Some((asset.path.clone(), src_t))
                } else {
                    None
                }
            })
            .ok_or_else(|| {
                format!(
                    "no active visual media clip at {:.2}s (and no live GUI viewport connected)",
                    t
                )
            })?;

        let (path, src_t) = candidate;
        let b64 = tokio::task::spawn_blocking(move || extract_frame_jpeg_base64(&path, src_t, w))
            .await
            .map_err(|e| format!("frame capture task failed: {}", e))?
            .map_err(|e| e.to_string())?;

        Ok(InspectedFrame {
            source: "ffmpeg_fallback".to_string(),
            time_sec: t,
            mime_type: "image/jpeg".to_string(),
            base64_jpeg: b64,
            scopes: None,
        })
    }

    pub async fn inspect_storyboard(
        &self,
        asset_id: Option<&str>,
        clip_id: Option<&str>,
        cols: u32,
        rows: u32,
    ) -> Result<StoryboardSheet, String> {
        let asset = match self.resolve_target_asset(asset_id, clip_id) {
            Ok(a) => a,
            Err(_) => {
                let st = self.snapshot().state;
                st.assets
                    .iter()
                    .find(|a| a.kind == MediaKind::Video)
                    .cloned()
                    .ok_or_else(|| "no video asset found in project for storyboard".to_string())?
            }
        };
        let path = asset.path.clone();
        let dur = asset.duration_sec;
        let c = cols.clamp(2, 4);
        let r = rows.clamp(2, 4);
        let (b64, timestamps) = tokio::task::spawn_blocking(move || {
            extract_storyboard_jpeg_base64(&path, dur, c, r, 240)
        })
        .await
        .map_err(|e| format!("storyboard task failed: {}", e))?
        .map_err(|e| e.to_string())?;

        Ok(StoryboardSheet {
            asset_id: asset.id,
            asset_name: asset.name,
            duration_sec: dur,
            cols: c,
            rows: r,
            timestamps,
            mime_type: "image/jpeg".to_string(),
            base64_jpeg: b64,
        })
    }

    fn resolve_target_asset(
        &self,
        asset_id: Option<&str>,
        clip_id: Option<&str>,
    ) -> Result<MediaAsset, String> {
        let state = self.snapshot().state;
        if let Some(cid) = clip_id {
            let clip = state
                .clip_by_id(cid)
                .ok_or_else(|| format!("clip not found: {}", cid))?;
            if let ClipKind::Media { asset_id, .. } = &clip.kind {
                return state
                    .asset_by_id(asset_id)
                    .cloned()
                    .ok_or_else(|| format!("asset not found: {}", asset_id));
            }
            return Err("selected clip is not a media clip".into());
        }
        if let Some(aid) = asset_id {
            return state
                .asset_by_id(aid)
                .cloned()
                .ok_or_else(|| format!("asset not found: {}", aid));
        }
        state
            .assets
            .first()
            .cloned()
            .ok_or_else(|| "no media assets in project".into())
    }

    pub async fn analyze_silences(
        &self,
        asset_id: Option<&str>,
        clip_id: Option<&str>,
        noise_db: f64,
        min_duration_sec: f64,
    ) -> Result<SilenceAnalysis, String> {
        let asset = self.resolve_target_asset(asset_id, clip_id)?;
        let path = asset.path.clone();
        let dur = Some(asset.duration_sec);
        tokio::task::spawn_blocking(move || detect_silences(&path, noise_db, min_duration_sec, dur))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    pub async fn analyze_scenes(
        &self,
        asset_id: Option<&str>,
        clip_id: Option<&str>,
        threshold: f64,
    ) -> Result<SceneAnalysis, String> {
        let asset = self.resolve_target_asset(asset_id, clip_id)?;
        let path = asset.path.clone();
        tokio::task::spawn_blocking(move || detect_scenes(&path, threshold))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    pub async fn analyze_beats(
        &self,
        asset_id: Option<&str>,
        clip_id: Option<&str>,
        min_interval_sec: f64,
        sensitivity: f64,
    ) -> Result<BeatAnalysis, String> {
        let asset = self.resolve_target_asset(asset_id, clip_id)?;
        let aid = asset.id.clone();
        let path = asset.path.clone();
        let res = tokio::task::spawn_blocking(move || detect_beats(&path, min_interval_sec, sensitivity))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;

        if !res.beats.is_empty() {
            let _ = self.dispatch(
                Actor::Human,
                Command::UpdateAssetBeats {
                    asset_id: aid,
                    beat_times: res.beats.clone(),
                },
            );
        }
        Ok(res)
    }

    /// Synthesizes (or reuses cached) studio SFX WAV and places it onto an audio track.
    pub async fn add_builtin_sfx(
        &self,
        actor: Actor,
        sfx_id: &str,
        start_sec: f64,
        track_id: Option<String>,
        volume: Option<f64>,
    ) -> Result<(MediaAsset, DispatchResult), String> {
        let info = find_sfx_info(sfx_id).ok_or_else(|| format!("unknown sfx_id '{}'", sfx_id))?;
        let base_dir = self.proxy_dir.clone();
        let sid = sfx_id.to_string();
        let wav_path = tokio::task::spawn_blocking(move || ensure_builtin_sfx_wav(&base_dir, &sid))
            .await
            .map_err(|e| e.to_string())??;
        let wav_str = wav_path.to_string_lossy().to_string();

        let snap = self.snapshot().state;
        let target_track = track_id.unwrap_or_else(|| "track_audio_1".to_string());
        let existing_asset = snap.assets.iter().find(|a| a.path == wav_str).cloned();

        let asset = if let Some(a) = existing_asset {
            a
        } else {
            let probe_p = wav_str.clone();
            let mut probed = tokio::task::spawn_blocking(move || probe_media(&probe_p))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            probed.name = format!("SFX: {}", info.name);
            probed
        };

        let mut cmds = vec![
            Command::RegisterAsset {
                asset: asset.clone(),
            },
            Command::AddMediaClip {
                track_id: target_track,
                asset_id: asset.id.clone(),
                start_sec: start_sec.max(0.0),
                duration_sec: None,
                source_start_sec: Some(0.0),
                name: Some(info.name.to_string()),
            },
        ];

        let res = self
            .dispatch(
                actor.clone(),
                Command::Batch {
                    label: format!("Add SFX '{}'", info.name),
                    commands: cmds.drain(..).collect(),
                },
            )
            .map_err(|e| e.to_string())?;

        if let (Some(vol), Some(cid)) = (volume, res.created_id.clone()) {
            let _ = self.dispatch(
                actor,
                Command::SetClipAudio {
                    clip_id: cid,
                    volume: Some(vol.clamp(0.0, 2.0)),
                    fade_in_sec: None,
                    fade_out_sec: None,
                    eq_low_db: None,
                    eq_mid_db: None,
                    eq_high_db: None,
                    duck_regions: None,
                },
            );
        }

        self.spawn_jobs_for_asset(asset.clone());
        Ok((asset, res))
    }

    /// Automatically ducks a background music clip whenever speech/foreground dialogue is active.
    pub async fn auto_duck_music(
        &self,
        actor: Actor,
        music_clip_id: &str,
        speech_clip_id: Option<&str>,
        duck_gain: f64,
        noise_db: f64,
    ) -> Result<(usize, DispatchResult), String> {
        let state = self.snapshot().state;
        let music_clip = state
            .clip_by_id(music_clip_id)
            .cloned()
            .ok_or_else(|| format!("music clip not found: {}", music_clip_id))?;

        let speech_clips: Vec<acut_core::Clip> = if let Some(scid) = speech_clip_id {
            let c = state
                .clip_by_id(scid)
                .cloned()
                .ok_or_else(|| format!("speech clip not found: {}", scid))?;
            vec![c]
        } else {
            state
                .clips
                .iter()
                .filter(|c| {
                    if c.id == music_clip_id {
                        return false;
                    }
                    if let ClipKind::Media {
                        asset_id, volume, ..
                    } = &c.kind
                    {
                        if *volume < 0.1 {
                            return false;
                        }
                        if let Some(a) = state.asset_by_id(asset_id) {
                            return a.has_audio && !a.name.starts_with("SFX:");
                        }
                    }
                    false
                })
                .cloned()
                .collect()
        };

        if speech_clips.is_empty() {
            return Err(
                "no audible speech/dialogue clips (volume >= 0.1) found to duck under".to_string(),
            );
        }

        let gain = duck_gain.clamp(0.05, 0.85);
        let mut regions: Vec<DuckRegion> = Vec::new();

        for sc in speech_clips {
            let ClipKind::Media {
                asset_id,
                source_start_sec,
                speed,
                speed_points,
                ..
            } = &sc.kind
            else {
                continue;
            };
            let Some(asset) = state.asset_by_id(asset_id).cloned() else {
                continue;
            };
            let path = asset.path.clone();
            let dur = Some(asset.duration_sec);
            let spd = average_ramp_speed(speed_points, *speed).clamp(0.1, 10.0);

            if let Ok(Ok(analysis)) = tokio::task::spawn_blocking(move || {
                detect_silences(&path, noise_db, 0.35, dur)
            })
            .await
            {
                let src_start = *source_start_sec;
                let src_end = src_start + sc.duration_sec * spd;
                for seg in analysis.speech_segments {
                    let s0 = seg.start_sec.max(src_start);
                    let s1 = seg.end_sec.min(src_end);
                    if s1 <= s0 + 0.08 {
                        continue;
                    }
                    let tl_start = sc.start_sec + (s0 - src_start) / spd;
                    let tl_end = sc.start_sec + (s1 - src_start) / spd;
                    // Map timeline window into music_clip local seconds
                    let local_s = (tl_start - music_clip.start_sec - 0.12).max(0.0);
                    let local_e =
                        (tl_end - music_clip.start_sec + 0.18).min(music_clip.duration_sec);
                    if local_e > local_s + 0.08 {
                        regions.push(DuckRegion {
                            start_sec: local_s,
                            end_sec: local_e,
                            gain,
                        });
                    }
                }
            }
        }

        regions.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
        let count = regions.len();
        let res = self
            .dispatch(
                actor,
                Command::SetClipAudio {
                    clip_id: music_clip_id.to_string(),
                    volume: None,
                    fade_in_sec: None,
                    fade_out_sec: None,
                    eq_low_db: None,
                    eq_mid_db: None,
                    eq_high_db: None,
                    duck_regions: Some(regions),
                },
            )
            .map_err(|e| e.to_string())?;

        Ok((count, res))
    }

    /// Detects silences on a clip and removes dead air in a single undoable atomic batch,
    /// packing the remaining speech segments cleanly end-to-end.
    pub async fn remove_silences_from_clip(
        &self,
        actor: Actor,
        clip_id: &str,
        noise_db: f64,
        min_duration_sec: f64,
        pad_sec: f64,
    ) -> Result<(SilenceAnalysis, DispatchResult), String> {
        let state = self.snapshot().state;
        let clip = state
            .clip_by_id(clip_id)
            .cloned()
            .ok_or_else(|| format!("clip not found: {}", clip_id))?;
        let ClipKind::Media {
            asset_id,
            source_start_sec,
            speed,
            ..
        } = &clip.kind
        else {
            return Err("remove_silences only applies to media clips".into());
        };
        let asset = state
            .asset_by_id(asset_id)
            .cloned()
            .ok_or_else(|| format!("asset not found: {}", asset_id))?;

        let path = asset.path.clone();
        let dur = Some(asset.duration_sec);
        let analysis =
            tokio::task::spawn_blocking(move || detect_silences(&path, noise_db, min_duration_sec, dur))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;

        if analysis.silences.is_empty() || analysis.speech_segments.is_empty() {
            return Err("no removable silence spans detected in this clip".into());
        }

        let spd = speed.clamp(0.1, 10.0);
        let clip_src_start = *source_start_sec;
        let clip_src_end = (clip_src_start + clip.duration_sec * spd).min(asset.duration_sec);
        let pad = pad_sec.clamp(0.0, 0.25);

        let mut commands: Vec<Command> = vec![Command::DeleteClip {
            clip_id: clip.id.clone(),
        }];
        let mut cursor = clip.start_sec;
        let mut kept_count = 0usize;

        for seg in &analysis.speech_segments {
            let s0 = (seg.start_sec - pad).max(clip_src_start);
            let s1 = (seg.end_sec + pad).min(clip_src_end);
            let src_len = s1 - s0;
            if src_len < 0.12 {
                continue;
            }
            let timeline_dur = (src_len / spd).max(0.1);
            kept_count += 1;
            commands.push(Command::AddMediaClip {
                track_id: clip.track_id.clone(),
                asset_id: asset.id.clone(),
                start_sec: (cursor * 1000.0).round() / 1000.0,
                duration_sec: Some((timeline_dur * 1000.0).round() / 1000.0),
                source_start_sec: Some((s0 * 1000.0).round() / 1000.0),
                name: Some(format!("{} ({})", clip.name, kept_count)),
            });
            cursor += timeline_dur;
        }

        if kept_count == 0 {
            return Err("no audible speech segments fell within clip bounds".into());
        }

        let res = self
            .dispatch(
                actor,
                Command::Batch {
                    label: format!(
                        "Remove {} silences from '{}'",
                        analysis.silences.len(),
                        clip.name
                    ),
                    commands,
                },
            )
            .map_err(|e| e.to_string())?;

        Ok((analysis, res))
    }

    /// Probes a local media file with real `ffprobe`, registers it in the project,
    /// optionally appends it onto a track, and spawns cancellable background thumbnail,
    /// scrub proxy, and streaming waveform jobs.
    pub async fn import_media_file(
        &self,
        actor: Actor,
        path: String,
        add_to_timeline: bool,
        track_id: Option<String>,
    ) -> Result<(MediaAsset, DispatchResult), String> {
        let probe_path = path.clone();
        let asset = tokio::task::spawn_blocking(move || probe_media(&probe_path))
            .await
            .map_err(|e| format!("probe task failed: {}", e))?
            .map_err(|e| e.to_string())?;

        let last_res = if add_to_timeline {
            let snap = self.snapshot().state;
            let target_track = track_id.unwrap_or_else(|| match asset.kind {
                MediaKind::Audio => "track_audio_1".to_string(),
                _ => "track_video_1".to_string(),
            });
            let start_sec = snap
                .clips
                .iter()
                .filter(|c| c.track_id == target_track)
                .map(|c| c.end_sec())
                .fold(0.0_f64, f64::max);

            self.dispatch(
                actor,
                Command::Batch {
                    label: format!("Imported '{}'", asset.name),
                    commands: vec![
                        Command::RegisterAsset {
                            asset: asset.clone(),
                        },
                        Command::AddMediaClip {
                            track_id: target_track,
                            asset_id: asset.id.clone(),
                            start_sec,
                            duration_sec: None,
                            source_start_sec: Some(0.0),
                            name: None,
                        },
                    ],
                },
            )
            .map_err(|e| e.to_string())?
        } else {
            self.dispatch(
                actor,
                Command::RegisterAsset {
                    asset: asset.clone(),
                },
            )
            .map_err(|e| e.to_string())?
        };

        self.spawn_jobs_for_asset(asset.clone());
        Ok((asset, last_res))
    }

    pub fn spawn_jobs_for_asset(&self, asset: MediaAsset) {
        let Ok(rt_handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let cancel = self.get_or_create_cancel(&asset.id);

        // Fast 320px JPEG thumbnail (~50ms even for multi-GB movies)
        let needs_thumb = asset.kind == MediaKind::Video
            && asset
                .thumbnail_path
                .as_deref()
                .map(|p| !std::path::Path::new(p).exists())
                .unwrap_or(true);
        if needs_thumb {
            let runtime = self.clone();
            let src_path = asset.path.clone();
            let asset_id = asset.id.clone();
            let dur = asset.duration_sec;
            let thumb_dir = self.proxy_dir.clone();
            let aid_key = asset.id.clone();
            let cancel_flag = cancel.clone();
            let h = rt_handle.spawn(async move {
                let id_for_job = asset_id.clone();
                let c_inner = cancel_flag.clone();
                let res = tokio::task::spawn_blocking(move || {
                    generate_thumbnail_cancellable(&src_path, &thumb_dir, &id_for_job, dur, Some(&c_inner))
                })
                .await;
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(Ok(thumb_path)) = res {
                    let _ = runtime.dispatch(
                        Actor::Human,
                        Command::UpdateAssetThumbnail {
                            asset_id,
                            thumbnail_path: thumb_path.to_string_lossy().to_string(),
                        },
                    );
                }
            });
            self.register_bg_job(&aid_key, h);
        }

        // Smart background proxy/remux (skips long web-native movies to prevent multi-GB bloat)
        let stream_direct = asset.duration_sec > 180.0 && is_web_native_video(&asset);
        let proxy_missing = asset
            .proxy_path
            .as_deref()
            .map(|p| !std::path::Path::new(p).exists())
            .unwrap_or(true);
        let needs_proxy = asset.kind == MediaKind::Video && !stream_direct && (!asset.proxy_ready || proxy_missing);
        if needs_proxy {
            let runtime = self.clone();
            let asset_clone = asset.clone();
            let asset_id = asset.id.clone();
            let proxy_dir = self.proxy_dir.clone();
            let aid_key = asset.id.clone();
            let cancel_flag = cancel.clone();
            let h = rt_handle.spawn(async move {
                let c_inner = cancel_flag.clone();
                let res = tokio::task::spawn_blocking(move || {
                    generate_scrub_proxy_smart_cancellable(&asset_clone, &proxy_dir, Some(&c_inner))
                })
                .await;
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(Ok(maybe_proxy)) = res {
                    let proxy_str = maybe_proxy.map(|p| p.to_string_lossy().to_string());
                    let _ = runtime.dispatch(
                        Actor::Human,
                        Command::UpdateAssetProxy {
                            asset_id: asset_id.clone(),
                            proxy_path: proxy_str.clone(),
                        },
                    );
                    if let Some(p) = proxy_str {
                        let _ = runtime.events.send(EngineEvent::ProxyReady {
                            asset_id,
                            proxy_path: p,
                        });
                    }
                }
            });
            self.register_bg_job(&aid_key, h);
        }

        // Streaming low-RAM audio waveform extraction for clips <= 15 minutes
        if asset.has_audio && asset.duration_sec <= 900.0 && asset.waveform_peaks.is_empty() {
            let runtime = self.clone();
            let src_path = asset.path.clone();
            let asset_id = asset.id.clone();
            let aid_key = asset.id.clone();
            let cancel_flag = cancel.clone();
            let h = rt_handle.spawn(async move {
                let c_inner = cancel_flag.clone();
                let res = tokio::task::spawn_blocking(move || {
                    extract_audio_waveform_cancellable(&src_path, 240, Some(&c_inner))
                })
                .await;
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(Ok(peaks)) = res {
                    if !peaks.is_empty() {
                        let _ = runtime.dispatch(
                            Actor::Human,
                            Command::UpdateAssetWaveform {
                                asset_id,
                                waveform_peaks: peaks,
                            },
                        );
                    }
                }
            });
            self.register_bg_job(&aid_key, h);
        }

        // Automatic beat grid extraction on dedicated Audio tracks/songs <= 10 minutes
        if asset.kind == MediaKind::Audio
            && asset.duration_sec >= 2.0
            && asset.duration_sec <= 600.0
            && asset.beat_times.is_empty()
        {
            let runtime = self.clone();
            let src_path = asset.path.clone();
            let asset_id = asset.id.clone();
            let aid_key = asset.id.clone();
            let cancel_flag = cancel;
            let h = rt_handle.spawn(async move {
                let res =
                    tokio::task::spawn_blocking(move || detect_beats(&src_path, 0.35, 0.65)).await;
                if cancel_flag.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(Ok(beats)) = res {
                    if !beats.beats.is_empty() {
                        let _ = runtime.dispatch(
                            Actor::Human,
                            Command::UpdateAssetBeats {
                                asset_id,
                                beat_times: beats.beats,
                            },
                        );
                    }
                }
            });
            self.register_bg_job(&aid_key, h);
        }
    }

    pub fn ensure_all_assets_ready(&self) {
        let assets = self.snapshot().state.assets;
        for asset in assets {
            if self.has_active_jobs(&asset.id) {
                continue;
            }
            if !std::path::Path::new(&asset.path).exists() {
                continue;
            }
            self.spawn_jobs_for_asset(asset);
        }
    }
}
