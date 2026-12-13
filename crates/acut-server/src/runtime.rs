use crate::export::ExportManager;
use acut_core::{
    detect_beats, detect_scenes, detect_silences, extract_audio_waveform,
    extract_frame_jpeg_base64, generate_scrub_proxy_smart, generate_thumbnail, probe_media,
    ActionLogEntry, Actor, BeatAnalysis, ClipKind, Command, CoreError, DispatchResult,
    EditorEngine, MediaAsset, MediaKind, ProjectState, SceneAnalysis, SilenceAnalysis,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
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
pub struct InspectedFrame {
    pub source: String,
    pub time_sec: f64,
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
}

type FrameWaiterMap = Arc<Mutex<HashMap<String, oneshot::Sender<Result<String, String>>>>>;
type AssetJobMap = Arc<Mutex<HashMap<String, Vec<JoinHandle<()>>>>>;

#[derive(Clone)]
pub struct AppRuntime {
    engine: Arc<RwLock<EditorEngine>>,
    events: broadcast::Sender<EngineEvent>,
    proxy_dir: PathBuf,
    export_manager: ExportManager,
    frame_waiters: FrameWaiterMap,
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
            bg_jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn register_bg_job(&self, asset_id: &str, handle: JoinHandle<()>) {
        self.bg_jobs
            .lock()
            .unwrap()
            .entry(asset_id.to_string())
            .or_default()
            .push(handle);
    }

    pub fn cancel_asset_jobs(&self, asset_id: &str) {
        if let Some(handles) = self.bg_jobs.lock().unwrap().remove(asset_id) {
            for h in handles {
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

        let (res, envelope) = {
            let mut eng = self.engine.write().expect("engine lock poisoned");
            let res = eng.dispatch(actor.clone(), cmd)?;
            let env = StateEnvelope {
                state: eng.state().clone(),
                can_undo: eng.can_undo(),
                can_redo: eng.can_redo(),
                can_undo_ai: eng.can_undo_ai(),
                action_log: eng.action_log().to_vec(),
            };
            (res, env)
        };

        if let Some((aid, proxy_p, thumb_p)) = cleanup_paths {
            self.cancel_asset_jobs(&aid);
            if let Some(p) = proxy_p {
                let _ = std::fs::remove_file(p);
            }
            if let Some(t) = thumb_p {
                let _ = std::fs::remove_file(t);
            }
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
        result: Result<String, String>,
    ) -> bool {
        if let Some(tx) = self.frame_waiters.lock().unwrap().remove(request_id) {
            let _ = tx.send(result);
            true
        } else {
            false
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

            if let Ok(Ok(Ok(b64))) = waited {
                return Ok(InspectedFrame {
                    source: "webgl_compositor".to_string(),
                    time_sec: t,
                    mime_type: "image/jpeg".to_string(),
                    base64_jpeg: b64,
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
                    let spd = speed.clamp(0.25, 4.0);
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
        let path = asset.path.clone();
        tokio::task::spawn_blocking(move || detect_beats(&path, min_interval_sec, sensitivity))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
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

        let spd = speed.clamp(0.25, 4.0);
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
    /// optionally appends it onto a track, and spawns background all-keyframe proxy
    /// and real audio waveform generation.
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

        let mut last_res = self
            .dispatch(
                actor.clone(),
                Command::RegisterAsset {
                    asset: asset.clone(),
                },
            )
            .map_err(|e| e.to_string())?;

        if add_to_timeline {
            let target_track = track_id.unwrap_or_else(|| match asset.kind {
                MediaKind::Audio => "track_audio_1".to_string(),
                _ => "track_video_1".to_string(),
            });
            let start_sec = last_res
                .state
                .clips
                .iter()
                .filter(|c| c.track_id == target_track)
                .map(|c| c.end_sec())
                .fold(0.0_f64, f64::max);

            last_res = self
                .dispatch(
                    actor,
                    Command::AddMediaClip {
                        track_id: target_track,
                        asset_id: asset.id.clone(),
                        start_sec,
                        duration_sec: None,
                        source_start_sec: Some(0.0),
                        name: None,
                    },
                )
                .map_err(|e| e.to_string())?;
        }

        // Fast 320px JPEG thumbnail (~50ms even for multi-GB movies)
        if asset.kind == MediaKind::Video {
            let runtime = self.clone();
            let src_path = asset.path.clone();
            let asset_id = asset.id.clone();
            let dur = asset.duration_sec;
            let thumb_dir = self.proxy_dir.clone();
            let aid_key = asset.id.clone();
            let h = tokio::spawn(async move {
                let id_for_job = asset_id.clone();
                let res = tokio::task::spawn_blocking(move || {
                    generate_thumbnail(&src_path, &thumb_dir, &id_for_job, dur)
                })
                .await;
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

        // Smart background proxy/remux (skips long web-native movies to prevent 20GB temp bloat)
        if asset.kind == MediaKind::Video && !asset.proxy_ready {
            let runtime = self.clone();
            let asset_clone = asset.clone();
            let asset_id = asset.id.clone();
            let proxy_dir = self.proxy_dir.clone();
            let aid_key = asset.id.clone();
            let h = tokio::spawn(async move {
                let res = tokio::task::spawn_blocking(move || {
                    generate_scrub_proxy_smart(&asset_clone, &proxy_dir)
                })
                .await;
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
        if asset.has_audio && asset.duration_sec <= 900.0 {
            let runtime = self.clone();
            let src_path = asset.path.clone();
            let asset_id = asset.id.clone();
            let aid_key = asset.id.clone();
            let h = tokio::spawn(async move {
                let res =
                    tokio::task::spawn_blocking(move || extract_audio_waveform(&src_path, 240))
                        .await;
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

        Ok((asset, last_res))
    }
}
