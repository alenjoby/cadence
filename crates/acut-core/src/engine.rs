use crate::commands::Command;
use crate::model::*;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::Path;
use thiserror::Error;
use uuid::Uuid;

const MAX_CLIP_DURATION_SEC: f64 = 43_200.0; // 12 hours max clip length

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("track not found: {0}")]
    TrackNotFound(String),
    #[error("asset not found: {0}")]
    AssetNotFound(String),
    #[error("clip not found: {0}")]
    ClipNotFound(String),
    #[error("track is locked: {0}")]
    TrackLocked(String),
    #[error("invalid operation: {0}")]
    InvalidOperation(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("serialization error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone)]
struct HistorySnapshot {
    state: ProjectState,
    actor: Actor,
    summary: String,
    batch_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DispatchResult {
    pub revision: u64,
    pub summary: String,
    pub created_id: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
    pub can_undo_ai: bool,
    pub state: ProjectState,
}

pub struct EditorEngine {
    state: ProjectState,
    undo_stack: Vec<HistorySnapshot>,
    redo_stack: Vec<HistorySnapshot>,
    action_log: Vec<ActionLogEntry>,
    max_history: usize,
}

impl Default for EditorEngine {
    fn default() -> Self {
        Self::new("Untitled Project")
    }
}

impl EditorEngine {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            state: ProjectState::new(name, ProjectSettings::default()),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            action_log: Vec::new(),
            max_history: 120,
        }
    }

    pub fn state(&self) -> &ProjectState {
        &self.state
    }

    pub fn action_log(&self) -> &[ActionLogEntry] {
        &self.action_log
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn can_undo_ai(&self) -> bool {
        self.undo_stack.iter().any(|h| h.actor.is_ai())
    }

    pub fn references_asset(&self, asset_id: &str) -> bool {
        self.state.asset_by_id(asset_id).is_some()
            || self
                .undo_stack
                .iter()
                .any(|h| h.state.asset_by_id(asset_id).is_some())
            || self
                .redo_stack
                .iter()
                .any(|h| h.state.asset_by_id(asset_id).is_some())
    }

    pub fn save_to_file(&self, path: impl AsRef<Path>) -> Result<(), CoreError> {
        let json = serde_json::to_string_pretty(&self.state)?;
        std::fs::write(path, json)?;
        Ok(())
    }

    pub fn load_from_file(&mut self, path: impl AsRef<Path>) -> Result<(), CoreError> {
        let raw = std::fs::read_to_string(path)?;
        let loaded: ProjectState = serde_json::from_str(&raw)?;
        self.state = loaded;
        self.undo_stack.clear();
        self.redo_stack.clear();
        Ok(())
    }

    pub fn dispatch(&mut self, actor: Actor, cmd: Command) -> Result<DispatchResult, CoreError> {
        match cmd {
            Command::Undo => return self.perform_undo(actor),
            Command::Redo => return self.perform_redo(actor),
            Command::UndoLastAiAction => return self.perform_undo_last_ai(actor),
            Command::Batch { label, commands } => {
                if commands.is_empty() {
                    return Err(CoreError::InvalidOperation("batch has no commands".into()));
                }
                let batch_id = format!("batch_{}", Uuid::new_v4().simple());
                let prev_state = self.state.clone();
                let mut working = self.state.clone();
                let mut last_created = None;

                for sub in commands {
                    let (_, created) = apply_mutation(&mut working, sub)?;
                    if created.is_some() {
                        last_created = created;
                    }
                }

                working.revision += 1;
                self.push_undo(HistorySnapshot {
                    state: prev_state,
                    actor: actor.clone(),
                    summary: label.clone(),
                    batch_id: Some(batch_id.clone()),
                });
                self.state = working;
                self.record_log(actor, "batch", &label, Some(batch_id));
                return Ok(self.build_result(label, last_created));
            }
            other => {
                let cmd_name = other.name();
                let ephemeral = other.is_ephemeral_ui_command();
                let prev_state = if ephemeral { None } else { Some(self.state.clone()) };
                let mut working = self.state.clone();
                let (summary, created_id) = apply_mutation(&mut working, other)?;

                if !ephemeral {
                    working.revision += 1;
                    if let Some(prev) = prev_state {
                        self.push_undo(HistorySnapshot {
                            state: prev,
                            actor: actor.clone(),
                            summary: summary.clone(),
                            batch_id: None,
                        });
                    }
                    self.record_log(actor, cmd_name, &summary, None);
                } else if matches!(
                    cmd_name,
                    "update_asset_proxy"
                        | "update_asset_thumbnail"
                        | "update_asset_waveform"
                        | "update_asset_beats"
                ) {
                    // Metadata updates bump state revision for live UI refresh without polluting undo/redo
                    working.revision += 1;
                }

                self.state = working;
                Ok(self.build_result(summary, created_id))
            }
        }
    }

    fn push_undo(&mut self, snap: HistorySnapshot) {
        self.undo_stack.push(snap);
        if self.undo_stack.len() > self.max_history {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
    }

    fn perform_undo(&mut self, actor: Actor) -> Result<DispatchResult, CoreError> {
        let Some(prev) = self.undo_stack.pop() else {
            return Err(CoreError::InvalidOperation("nothing to undo".into()));
        };
        let current = self.state.clone();
        self.redo_stack.push(HistorySnapshot {
            state: current,
            actor: prev.actor.clone(),
            summary: prev.summary.clone(),
            batch_id: prev.batch_id.clone(),
        });
        let mut restored = prev.state;
        restored.revision = self.state.revision + 1;
        self.state = restored;
        let msg = format!("Undid: {}", prev.summary);
        self.record_log(actor, "undo", &msg, prev.batch_id);
        Ok(self.build_result(msg, None))
    }

    fn perform_redo(&mut self, actor: Actor) -> Result<DispatchResult, CoreError> {
        let Some(next) = self.redo_stack.pop() else {
            return Err(CoreError::InvalidOperation("nothing to redo".into()));
        };
        let current = self.state.clone();
        self.undo_stack.push(HistorySnapshot {
            state: current,
            actor: next.actor.clone(),
            summary: next.summary.clone(),
            batch_id: next.batch_id.clone(),
        });
        let mut restored = next.state;
        restored.revision = self.state.revision + 1;
        self.state = restored;
        let msg = format!("Redid: {}", next.summary);
        self.record_log(actor, "redo", &msg, next.batch_id);
        Ok(self.build_result(msg, None))
    }

    fn perform_undo_last_ai(&mut self, actor: Actor) -> Result<DispatchResult, CoreError> {
        let Some(last_ai_idx) = self.undo_stack.iter().rposition(|h| h.actor.is_ai()) else {
            return Err(CoreError::InvalidOperation("no AI action to undo".into()));
        };

        let last_ai_snap = &self.undo_stack[last_ai_idx];
        let turn_batch = last_ai_snap.batch_id.clone();
        let turn_actor = last_ai_snap.actor.clone();
        let is_grouped_turn = matches!(
            &turn_actor,
            Actor::Ai { client: Some(c) } if c.starts_with("ai_turn:")
        );

        let mut start_idx = last_ai_idx;
        while start_idx > 0 {
            let prev = &self.undo_stack[start_idx - 1];
            if !prev.actor.is_ai() {
                break;
            }
            let same_batch = turn_batch.is_some() && prev.batch_id == turn_batch;
            let same_turn = is_grouped_turn && prev.actor == turn_actor;
            if same_batch || same_turn {
                start_idx -= 1;
            } else {
                break;
            }
        }

        let step_count = last_ai_idx - start_idx + 1;
        let current = self.state.clone();

        // Preserve any human edits performed after this AI turn on the redo stack
        for i in ((last_ai_idx + 1)..self.undo_stack.len()).rev() {
            let snap = &self.undo_stack[i];
            let next_state = if i + 1 < self.undo_stack.len() {
                self.undo_stack[i + 1].state.clone()
            } else {
                current.clone()
            };
            self.redo_stack.push(HistorySnapshot {
                state: next_state,
                actor: snap.actor.clone(),
                summary: snap.summary.clone(),
                batch_id: snap.batch_id.clone(),
            });
        }

        let state_after_ai = if last_ai_idx + 1 < self.undo_stack.len() {
            self.undo_stack[last_ai_idx + 1].state.clone()
        } else {
            current
        };
        let ai_summary = if step_count > 1 {
            format!("{} (+{} AI steps)", self.undo_stack[last_ai_idx].summary, step_count - 1)
        } else {
            self.undo_stack[last_ai_idx].summary.clone()
        };

        self.redo_stack.push(HistorySnapshot {
            state: state_after_ai,
            actor: turn_actor,
            summary: ai_summary.clone(),
            batch_id: turn_batch.clone(),
        });

        let mut restored = self.undo_stack[start_idx].state.clone();
        restored.revision = self.state.revision + 1;
        self.undo_stack.truncate(start_idx);
        self.state = restored;

        let msg = format!("Rolled back AI edit: {}", ai_summary);
        self.record_log(actor, "undo_last_ai_action", &msg, turn_batch);
        Ok(self.build_result(msg, None))
    }

    fn record_log(
        &mut self,
        actor: Actor,
        command_name: &str,
        summary: &str,
        batch_id: Option<String>,
    ) {
        self.action_log.push(ActionLogEntry {
            id: format!("act_{}", Uuid::new_v4().simple()),
            timestamp: Utc::now(),
            actor,
            command_name: command_name.to_string(),
            summary: summary.to_string(),
            batch_id,
        });
        if self.action_log.len() > 250 {
            self.action_log.remove(0);
        }
    }

    fn build_result(&self, summary: String, created_id: Option<String>) -> DispatchResult {
        DispatchResult {
            revision: self.state.revision,
            summary,
            created_id,
            can_undo: self.can_undo(),
            can_redo: self.can_redo(),
            can_undo_ai: self.can_undo_ai(),
            state: self.state.clone(),
        }
    }
}

fn ensure_track_unlocked(state: &ProjectState, track_id: &str) -> Result<(), CoreError> {
    let track = state
        .track_by_id(track_id)
        .ok_or_else(|| CoreError::TrackNotFound(track_id.to_string()))?;
    if track.locked {
        return Err(CoreError::TrackLocked(track_id.to_string()));
    }
    Ok(())
}

fn apply_mutation(
    state: &mut ProjectState,
    cmd: Command,
) -> Result<(String, Option<String>), CoreError> {
    match cmd {
        Command::NewProject {
            name,
            width,
            height,
            fps,
        } => {
            let settings = ProjectSettings {
                width: width.unwrap_or(1920).clamp(320, 3840),
                height: height.unwrap_or(1080).clamp(320, 3840),
                fps: fps.unwrap_or(30.0).clamp(12.0, 120.0),
                background_color: "#000000".to_string(),
            };
            let next = ProjectState::new(name.clone(), settings);
            let id = next.id.clone();
            *state = next;
            Ok((format!("Created project '{}'", name), Some(id)))
        }
        Command::RenameProject { name } => {
            let clean = name.trim();
            if clean.is_empty() {
                return Err(CoreError::InvalidOperation("project name cannot be empty".into()));
            }
            state.name = clean.to_string();
            Ok((format!("Renamed project to '{}'", state.name), None))
        }
        Command::SetProjectSettings {
            width,
            height,
            fps,
            background_color,
        } => {
            if let Some(w) = width {
                state.settings.width = (w.clamp(320, 3840) / 2) * 2;
            }
            if let Some(h) = height {
                state.settings.height = (h.clamp(320, 3840) / 2) * 2;
            }
            if let Some(f) = fps {
                state.settings.fps = f.clamp(12.0, 120.0);
            }
            if let Some(bg) = background_color {
                state.settings.background_color = bg;
            }
            Ok((
                format!(
                    "Updated settings ({}x{} @ {}fps)",
                    state.settings.width, state.settings.height, state.settings.fps
                ),
                None,
            ))
        }
        Command::RegisterAsset { asset } => {
            let id = asset.id.clone();
            let name = asset.name.clone();
            if let Some(existing) = state.assets.iter_mut().find(|a| a.id == id) {
                *existing = asset;
            } else {
                state.assets.push(asset);
            }
            Ok((format!("Imported '{}'", name), Some(id)))
        }
        Command::RemoveAsset { asset_id } => {
            let idx = state
                .assets
                .iter()
                .position(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
            let removed = state.assets.remove(idx);
            let mut removed_clip_ids = Vec::new();
            state.clips.retain(|c| {
                let matches_asset = matches!(
                    &c.kind,
                    ClipKind::Media { asset_id: aid, .. } if aid == &asset_id
                );
                if matches_asset {
                    removed_clip_ids.push(c.id.clone());
                }
                !matches_asset
            });
            if let Some(sel) = &state.selected_clip_id {
                if removed_clip_ids.contains(sel) {
                    state.selected_clip_id = None;
                }
            }
            Ok((
                format!(
                    "Removed '{}' ({} timeline clips removed)",
                    removed.name,
                    removed_clip_ids.len()
                ),
                None,
            ))
        }
        Command::UpdateAssetProxy {
            asset_id,
            proxy_path,
        } => {
            let asset = state
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
            asset.proxy_path = proxy_path;
            asset.proxy_ready = true;
            Ok((format!("Proxy ready for '{}'", asset.name), None))
        }
        Command::UpdateAssetThumbnail {
            asset_id,
            thumbnail_path,
        } => {
            let asset = state
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
            asset.thumbnail_path = Some(thumbnail_path);
            Ok((format!("Thumbnail ready for '{}'", asset.name), None))
        }
        Command::UpdateAssetWaveform {
            asset_id,
            waveform_peaks,
        } => {
            let asset = state
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
            asset.waveform_peaks = waveform_peaks;
            Ok((format!("Waveform ready for '{}'", asset.name), None))
        }
        Command::UpdateAssetBeats {
            asset_id,
            beat_times,
        } => {
            let asset = state
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
            let count = beat_times.len();
            asset.beat_times = beat_times;
            Ok((
                format!("Detected {} beat markers for '{}'", count, asset.name),
                None,
            ))
        }
        Command::AddTrack { name, kind } => {
            let id = format!("track_{}", Uuid::new_v4().simple());
            state.tracks.push(Track {
                id: id.clone(),
                name: name.clone(),
                kind,
                muted: false,
                locked: false,
                visible: true,
            });
            Ok((format!("Added track '{}'", name), Some(id)))
        }
        Command::ToggleTrackMute { track_id } => {
            let track = state
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id.clone()))?;
            track.muted = !track.muted;
            Ok((
                format!(
                    "{} track '{}'",
                    if track.muted { "Muted" } else { "Unmuted" },
                    track.name
                ),
                None,
            ))
        }
        Command::ToggleTrackLock { track_id } => {
            let track = state
                .tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id.clone()))?;
            track.locked = !track.locked;
            Ok((
                format!(
                    "{} track '{}'",
                    if track.locked { "Locked" } else { "Unlocked" },
                    track.name
                ),
                None,
            ))
        }
        Command::AddMediaClip {
            track_id,
            asset_id,
            start_sec,
            duration_sec,
            source_start_sec,
            name,
        } => {
            ensure_track_unlocked(state, &track_id)?;
            let asset = state
                .asset_by_id(&asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?
                .clone();
            let src_start = source_start_sec.unwrap_or(0.0).max(0.0);
            let default_dur = if asset.kind == MediaKind::Image {
                4.0
            } else {
                (asset.duration_sec - src_start).max(0.2)
            };
            let dur = duration_sec.unwrap_or(default_dur).clamp(0.1, MAX_CLIP_DURATION_SEC);
            let clip_id = format!("clip_{}", Uuid::new_v4().simple());
            let clip_name = name.unwrap_or_else(|| asset.name.clone());
            state.clips.push(Clip {
                id: clip_id.clone(),
                track_id,
                name: clip_name.clone(),
                start_sec: start_sec.max(0.0),
                duration_sec: dur,
                kind: ClipKind::Media {
                    asset_id,
                    source_start_sec: src_start,
                    speed: 1.0,
                    speed_points: Vec::new(),
                    reversed: false,
                    volume: 1.0,
                    fade_in_sec: 0.0,
                    fade_out_sec: 0.0,
                    eq_low_db: 0.0,
                    eq_mid_db: 0.0,
                    eq_high_db: 0.0,
                    duck_regions: Vec::new(),
                },
                transform: Transform::default(),
                color: ColorGrade::default(),
                chroma_key: ChromaKey::default(),
                mask: MaskConfig::default(),
                adjustment_masks: Vec::new(),
                transition_out: None,
                keyframes: Vec::new(),
            });
            state.selected_clip_id = Some(clip_id.clone());
            Ok((format!("Added clip '{}'", clip_name), Some(clip_id)))
        }
        Command::AddTextClip {
            track_id,
            content,
            start_sec,
            duration_sec,
            subtitle,
            template_id,
            accent_color,
            letter_spacing,
            font_size,
            color,
            bg_color,
            animation,
        } => {
            ensure_track_unlocked(state, &track_id)?;
            let clip_id = format!("txt_{}", Uuid::new_v4().simple());
            let label = content.chars().take(24).collect::<String>();
            state.clips.push(Clip {
                id: clip_id.clone(),
                track_id,
                name: if label.is_empty() {
                    "Text".to_string()
                } else {
                    label
                },
                start_sec: start_sec.max(0.0),
                duration_sec: duration_sec.clamp(0.2, MAX_CLIP_DURATION_SEC),
                kind: ClipKind::Text {
                    content: content.clone(),
                    subtitle,
                    template_id,
                    accent_color,
                    letter_spacing,
                    font_family: "Inter".to_string(),
                    font_size: font_size.unwrap_or(54.0).clamp(10.0, 240.0),
                    color: color.unwrap_or_else(|| "#FFFFFF".to_string()),
                    stroke_color: "#000000".to_string(),
                    stroke_width: 2.0,
                    bg_color,
                    animation: animation.unwrap_or_else(|| "none".to_string()),
                },
                transform: Transform::default(),
                color: ColorGrade::default(),
                chroma_key: ChromaKey::default(),
                mask: MaskConfig::default(),
                adjustment_masks: Vec::new(),
                transition_out: None,
                keyframes: Vec::new(),
            });
            state.selected_clip_id = Some(clip_id.clone());
            Ok((format!("Added text '{}'", content), Some(clip_id)))
        }
        Command::AddAdjustmentClip {
            track_id,
            start_sec,
            duration_sec,
            name,
        } => {
            ensure_track_unlocked(state, &track_id)?;
            let clip_id = format!("adj_{}", Uuid::new_v4().simple());
            let clean_name = name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Adjustment Layer".to_string());
            state.clips.push(Clip {
                id: clip_id.clone(),
                track_id,
                name: clean_name.clone(),
                start_sec: start_sec.max(0.0),
                duration_sec: duration_sec.clamp(0.2, MAX_CLIP_DURATION_SEC),
                kind: ClipKind::Adjustment {},
                transform: Transform::default(),
                color: ColorGrade::default(),
                chroma_key: ChromaKey::default(),
                mask: MaskConfig::default(),
                adjustment_masks: Vec::new(),
                transition_out: None,
                keyframes: Vec::new(),
            });
            state.selected_clip_id = Some(clip_id.clone());
            Ok((format!("Added adjustment layer '{}'", clean_name), Some(clip_id)))
        }
        Command::AddEffectClip {
            track_id,
            effect_id,
            name,
            start_sec,
            duration_sec,
            intensity,
            params,
        } => {
            ensure_track_unlocked(state, &track_id)?;
            let clip_id = format!("fx_{}", Uuid::new_v4().simple());
            state.clips.push(Clip {
                id: clip_id.clone(),
                track_id,
                name: name.clone(),
                start_sec: start_sec.max(0.0),
                duration_sec: duration_sec.clamp(0.2, MAX_CLIP_DURATION_SEC),
                kind: ClipKind::Effect {
                    effect_id,
                    intensity: intensity.unwrap_or(0.8).clamp(0.0, 2.0),
                    params,
                },
                transform: Transform::default(),
                color: ColorGrade::default(),
                chroma_key: ChromaKey::default(),
                mask: MaskConfig::default(),
                adjustment_masks: Vec::new(),
                transition_out: None,
                keyframes: Vec::new(),
            });
            state.selected_clip_id = Some(clip_id.clone());
            Ok((format!("Added effect '{}'", name), Some(clip_id)))
        }
        Command::MoveClip {
            clip_id,
            track_id,
            start_sec,
        } => {
            if let Some(ref tid) = track_id {
                ensure_track_unlocked(state, tid)?;
            }
            let current_track = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .track_id
                .clone();
            ensure_track_unlocked(state, &current_track)?;

            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            if let Some(tid) = track_id {
                clip.track_id = tid;
            }
            clip.start_sec = start_sec.max(0.0);
            Ok((format!("Moved '{}' to {:.2}s", clip.name, clip.start_sec), None))
        }
        Command::TrimClipStart { clip_id, delta_sec } => {
            let clip_copy = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &clip_copy.track_id)?;

            let asset_info = match &clip_copy.kind {
                ClipKind::Media { asset_id, .. } => state.asset_by_id(asset_id).cloned(),
                _ => None,
            };

            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;

            let max_delta = clip.duration_sec - 0.2;
            let mut applied = delta_sec.clamp(-clip.start_sec, max_delta);

            if let ClipKind::Media {
                ref mut source_start_sec,
                speed,
                ..
            } = clip.kind
            {
                let is_image = asset_info
                    .as_ref()
                    .map(|a| a.kind == MediaKind::Image)
                    .unwrap_or(false);
                if !is_image {
                    let min_delta = -(*source_start_sec / speed.max(0.1));
                    applied = applied.max(min_delta);
                    *source_start_sec = (*source_start_sec + applied * speed).max(0.0);
                }
            }

            clip.start_sec = (clip.start_sec + applied).max(0.0);
            clip.duration_sec = (clip.duration_sec - applied).max(0.2);
            Ok((format!("Trimmed start of '{}'", clip.name), None))
        }
        Command::TrimClipEnd { clip_id, delta_sec } => {
            let clip_copy = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &clip_copy.track_id)?;

            let max_dur = match &clip_copy.kind {
                ClipKind::Media {
                    asset_id,
                    source_start_sec,
                    speed,
                    ..
                } => match state.asset_by_id(asset_id) {
                    Some(a) if a.kind != MediaKind::Image => {
                        ((a.duration_sec - *source_start_sec) / speed.max(0.1)).max(0.2)
                    }
                    _ => MAX_CLIP_DURATION_SEC,
                },
                _ => MAX_CLIP_DURATION_SEC,
            };

            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            clip.duration_sec = (clip.duration_sec + delta_sec).clamp(0.2, max_dur);
            Ok((
                format!("Resized '{}' to {:.2}s", clip.name, clip.duration_sec),
                None,
            ))
        }
        Command::SplitClip { clip_id, at_sec } => {
            let orig = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &orig.track_id)?;

            let offset = at_sec - orig.start_sec;
            if offset <= 0.1 || offset >= orig.duration_sec - 0.1 {
                return Err(CoreError::InvalidOperation(
                    "split point must be inside the clip".into(),
                ));
            }

            let right_id = format!("clip_{}", Uuid::new_v4().simple());
            let mut right = orig.clone();
            right.id = right_id.clone();
            right.start_sec = at_sec;
            right.duration_sec = orig.duration_sec - offset;
            if let ClipKind::Media {
                ref mut source_start_sec,
                speed,
                ..
            } = right.kind
            {
                *source_start_sec += offset * speed;
            }
            right.keyframes = orig
                .keyframes
                .iter()
                .filter(|k| k.time_sec >= offset)
                .map(|k| Keyframe {
                    time_sec: k.time_sec - offset,
                    ..k.clone()
                })
                .collect();

            if let Some(left) = state.clips.iter_mut().find(|c| c.id == clip_id) {
                left.duration_sec = offset;
                left.transition_out = None;
                left.keyframes.retain(|k| k.time_sec <= offset);
            }

            state.clips.push(right);
            state.selected_clip_id = Some(right_id.clone());
            Ok((format!("Split '{}' at {:.2}s", orig.name, at_sec), Some(right_id)))
        }
        Command::DeleteClip { clip_id } => {
            let orig = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &orig.track_id)?;
            state.clips.retain(|c| c.id != clip_id);
            if state.selected_clip_id.as_deref() == Some(clip_id.as_str()) {
                state.selected_clip_id = None;
            }
            Ok((format!("Deleted '{}'", orig.name), None))
        }
        Command::DuplicateClip { clip_id } => {
            let orig = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &orig.track_id)?;
            let new_id = format!("clip_{}", Uuid::new_v4().simple());
            let mut copy = orig.clone();
            copy.id = new_id.clone();
            copy.start_sec = orig.end_sec();
            copy.name = format!("{} (Copy)", orig.name);
            state.clips.push(copy);
            state.selected_clip_id = Some(new_id.clone());
            Ok((format!("Duplicated '{}'", orig.name), Some(new_id)))
        }
        Command::SetClipSpeed {
            clip_id,
            speed,
            reversed,
            keep_duration,
        } => {
            let clip_copy = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &clip_copy.track_id)?;
            let safe_speed = speed.clamp(0.1, 10.0);
            let lock_dur = keep_duration.unwrap_or(false);
            let is_video_track = state
                .tracks
                .iter()
                .find(|t| t.id == clip_copy.track_id)
                .map(|t| t.kind == TrackKind::Video)
                .unwrap_or(false);
            let old_end = clip_copy.start_sec + clip_copy.duration_sec;

            let max_locked_dur = match &clip_copy.kind {
                ClipKind::Media {
                    asset_id,
                    source_start_sec,
                    ..
                } => match state.asset_by_id(asset_id) {
                    Some(a) if a.kind != MediaKind::Image => {
                        ((a.duration_sec - *source_start_sec) / safe_speed).max(0.2)
                    }
                    _ => MAX_CLIP_DURATION_SEC,
                },
                _ => MAX_CLIP_DURATION_SEC,
            };

            let (clip_name, delta) = {
                let clip = state
                    .clips
                    .iter_mut()
                    .find(|c| c.id == clip_id)
                    .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
                if let ClipKind::Media {
                    speed: ref mut old_speed,
                    speed_points: ref mut pts,
                    reversed: ref mut rev,
                    ..
                } = clip.kind
                {
                    let prev_eff = average_ramp_speed(pts, *old_speed);
                    let ratio = prev_eff / safe_speed;
                    *old_speed = safe_speed;
                    pts.clear();
                    if let Some(r) = reversed {
                        *rev = r;
                    }
                    let old_dur = clip.duration_sec;
                    if lock_dur {
                        clip.duration_sec = old_dur.min(max_locked_dur).clamp(0.2, MAX_CLIP_DURATION_SEC);
                    } else {
                        clip.duration_sec = (old_dur * ratio).clamp(0.2, MAX_CLIP_DURATION_SEC);
                    }
                    (clip.name.clone(), clip.duration_sec - old_dur)
                } else {
                    return Err(CoreError::InvalidOperation(
                        "speed only applies to media clips".into(),
                    ));
                }
            };

            // Magnetic ripple-shift subsequent clips on primary Video tracks (unless keep_duration is true)
            if !lock_dur && is_video_track && delta.abs() > 1e-4 {
                for other in state.clips.iter_mut() {
                    if other.track_id == clip_copy.track_id
                        && other.id != clip_id
                        && other.start_sec >= old_end - 0.05
                    {
                        other.start_sec = (other.start_sec + delta).max(0.0);
                    }
                }
            }

            Ok((
                format!(
                    "Set '{}' speed to {:.2}x{}",
                    clip_name,
                    safe_speed,
                    if lock_dur { " (slot duration locked)" } else { "" }
                ),
                None,
            ))
        }
        Command::SetClipSpeedRamp {
            clip_id,
            points,
            keep_duration,
        } => {
            let clip_copy = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .clone();
            ensure_track_unlocked(state, &clip_copy.track_id)?;
            let lock_dur = keep_duration.unwrap_or(true);
            let is_video_track = state
                .tracks
                .iter()
                .find(|t| t.id == clip_copy.track_id)
                .map(|t| t.kind == TrackKind::Video)
                .unwrap_or(false);
            let old_end = clip_copy.start_sec + clip_copy.duration_sec;

            let mut cleaned: Vec<SpeedPoint> = points
                .into_iter()
                .map(|p| SpeedPoint {
                    time_norm: p.time_norm.clamp(0.0, 1.0),
                    speed: p.speed.clamp(0.1, 8.0),
                })
                .collect();
            cleaned.sort_by(|a, b| a.time_norm.total_cmp(&b.time_norm));

            let (clip_name, avg_spd, delta) = {
                let clip = state
                    .clips
                    .iter_mut()
                    .find(|c| c.id == clip_id)
                    .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
                if let ClipKind::Media {
                    speed,
                    ref mut speed_points,
                    ..
                } = clip.kind
                {
                    let prev_eff = average_ramp_speed(speed_points, speed);
                    let next_eff = average_ramp_speed(&cleaned, speed);
                    *speed_points = cleaned;
                    let old_dur = clip.duration_sec;
                    if !lock_dur {
                        clip.duration_sec =
                            (old_dur * (prev_eff / next_eff)).clamp(0.2, MAX_CLIP_DURATION_SEC);
                    }
                    (clip.name.clone(), next_eff, clip.duration_sec - old_dur)
                } else {
                    return Err(CoreError::InvalidOperation(
                        "speed ramp only applies to media clips".into(),
                    ));
                }
            };

            if !lock_dur && is_video_track && delta.abs() > 1e-4 {
                for other in state.clips.iter_mut() {
                    if other.track_id == clip_copy.track_id
                        && other.id != clip_id
                        && other.start_sec >= old_end - 0.05
                    {
                        other.start_sec = (other.start_sec + delta).max(0.0);
                    }
                }
            }

            Ok((
                format!("Updated speed ramp on '{}' (avg {:.2}x)", clip_name, avg_spd),
                None,
            ))
        }
        Command::SetClipAudio {
            clip_id,
            volume,
            fade_in_sec,
            fade_out_sec,
            eq_low_db,
            eq_mid_db,
            eq_high_db,
            duck_regions,
        } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            if let ClipKind::Media {
                volume: ref mut v,
                fade_in_sec: ref mut fi,
                fade_out_sec: ref mut fo,
                eq_low_db: ref mut el,
                eq_mid_db: ref mut em,
                eq_high_db: ref mut eh,
                duck_regions: ref mut dr,
                ..
            } = clip.kind
            {
                if let Some(val) = volume {
                    *v = val.clamp(0.0, 2.0);
                }
                if let Some(val) = fade_in_sec {
                    *fi = val.clamp(0.0, 10.0);
                }
                if let Some(val) = fade_out_sec {
                    *fo = val.clamp(0.0, 10.0);
                }
                if let Some(val) = eq_low_db {
                    *el = val.clamp(-15.0, 15.0);
                }
                if let Some(val) = eq_mid_db {
                    *em = val.clamp(-15.0, 15.0);
                }
                if let Some(val) = eq_high_db {
                    *eh = val.clamp(-15.0, 15.0);
                }
                if let Some(regions) = duck_regions {
                    *dr = regions
                        .into_iter()
                        .filter(|r| r.end_sec > r.start_sec + 0.02)
                        .map(|r| DuckRegion {
                            start_sec: r.start_sec.max(0.0),
                            end_sec: r.end_sec.max(0.0),
                            gain: r.gain.clamp(0.0, 1.0),
                        })
                        .collect();
                }
                Ok((format!("Updated audio for '{}'", clip.name), None))
            } else {
                Err(CoreError::InvalidOperation("audio settings only apply to media clips".into()))
            }
        }
        Command::SetClipTransform { clip_id, transform } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            clip.transform = transform;
            Ok((format!("Updated transform for '{}'", clip.name), None))
        }
        Command::SetClipColor { clip_id, mut color } => {
            color.brightness = color.brightness.clamp(-1.0, 1.0);
            color.contrast = color.contrast.clamp(-1.0, 1.0);
            color.saturation = color.saturation.clamp(-1.0, 1.0);
            color.exposure = color.exposure.clamp(-2.0, 2.0);
            color.highlights = color.highlights.clamp(-1.0, 1.0);
            color.shadows = color.shadows.clamp(-1.0, 1.0);
            color.whites = color.whites.clamp(-1.0, 1.0);
            color.blacks = color.blacks.clamp(-1.0, 1.0);
            color.temperature = color.temperature.clamp(-1.0, 1.0);
            color.tint = color.tint.clamp(-1.0, 1.0);
            color.vibrance = color.vibrance.clamp(-1.0, 1.0);
            color.clarity = color.clarity.clamp(-1.0, 1.0);
            color.dehaze = color.dehaze.clamp(-1.0, 1.0);
            color.vignette = color.vignette.clamp(0.0, 1.0);
            color.sharpen = color.sharpen.clamp(0.0, 1.0);
            color.fade = color.fade.clamp(0.0, 1.0);
            color.lut_intensity = color.lut_intensity.clamp(0.0, 1.0);
            for i in 0..3 {
                color.lift[i] = color.lift[i].clamp(-0.5, 0.5);
                color.gamma[i] = color.gamma[i].clamp(-0.5, 0.5);
                color.gain[i] = color.gain[i].clamp(-0.5, 0.5);
            }
            for i in 0..5 {
                color.luma_curve[i] = color.luma_curve[i].clamp(0.0, 1.0);
            }
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            clip.color = color;
            Ok((format!("Updated color grade for '{}'", clip.name), None))
        }
        Command::SetClipChromaKey {
            clip_id,
            chroma_key,
        } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            clip.chroma_key = chroma_key;
            Ok((format!("Updated chroma key for '{}'", clip.name), None))
        }
        Command::SetClipMask { clip_id, mask } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            clip.mask = mask;
            Ok((format!("Updated mask for '{}'", clip.name), None))
        }
        Command::AddAdjustmentMask {
            clip_id,
            name,
            geometry,
            invert,
            amount,
            adjustments,
        } => {
            let clip_track = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .track_id
                .clone();
            ensure_track_unlocked(state, &clip_track)?;
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            let mask_id = format!("lrmask_{}", Uuid::new_v4().simple());
            let clean_name = if name.trim().is_empty() {
                format!("Mask {}", clip.adjustment_masks.len() + 1)
            } else {
                name.trim().to_string()
            };
            clip.adjustment_masks.push(AdjustmentMask {
                id: mask_id.clone(),
                name: clean_name.clone(),
                enabled: true,
                invert: invert.unwrap_or(false),
                amount: amount.unwrap_or(1.0).clamp(0.0, 2.0),
                geometry: clamp_mask_geometry(geometry),
                adjustments: clamp_local_adjustments(adjustments.unwrap_or_default()),
            });
            Ok((
                format!("Added adjustment mask '{}' to '{}'", clean_name, clip.name),
                Some(mask_id),
            ))
        }
        Command::UpdateAdjustmentMask {
            clip_id,
            mask_id,
            name,
            enabled,
            invert,
            amount,
            geometry,
            adjustments,
        } => {
            let clip_track = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .track_id
                .clone();
            ensure_track_unlocked(state, &clip_track)?;
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            let clip_name = clip.name.clone();
            let m = clip
                .adjustment_masks
                .iter_mut()
                .find(|m| m.id == mask_id)
                .ok_or_else(|| CoreError::InvalidOperation(format!("mask not found: {}", mask_id)))?;
            if let Some(n) = name {
                let trimmed = n.trim();
                if !trimmed.is_empty() {
                    m.name = trimmed.to_string();
                }
            }
            if let Some(en) = enabled {
                m.enabled = en;
            }
            if let Some(inv) = invert {
                m.invert = inv;
            }
            if let Some(amt) = amount {
                m.amount = amt.clamp(0.0, 2.0);
            }
            if let Some(geo) = geometry {
                m.geometry = clamp_mask_geometry(geo);
            }
            if let Some(adj) = adjustments {
                m.adjustments = clamp_local_adjustments(adj);
            }
            Ok((format!("Updated mask '{}' on '{}'", m.name, clip_name), None))
        }
        Command::RemoveAdjustmentMask { clip_id, mask_id } => {
            let clip_track = state
                .clip_by_id(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?
                .track_id
                .clone();
            ensure_track_unlocked(state, &clip_track)?;
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            let prev_len = clip.adjustment_masks.len();
            clip.adjustment_masks.retain(|m| m.id != mask_id);
            if clip.adjustment_masks.len() == prev_len {
                return Err(CoreError::InvalidOperation(format!("mask not found: {}", mask_id)));
            }
            Ok((format!("Removed adjustment mask on '{}'", clip.name), None))
        }
        Command::SetClipTransition {
            clip_id,
            transition,
        } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            let label = transition
                .as_ref()
                .map(|t| t.transition_id.clone())
                .unwrap_or_else(|| "none".to_string());
            clip.transition_out = transition;
            Ok((format!("Set transition '{}' on '{}'", label, clip.name), None))
        }
        Command::UpsertKeyframe { clip_id, keyframe } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            let t = keyframe.time_sec.clamp(0.0, clip.duration_sec);
            let mut kf = keyframe;
            kf.time_sec = t;
            if let Some(existing) = clip
                .keyframes
                .iter_mut()
                .find(|k| (k.time_sec - t).abs() < 0.05)
            {
                *existing = kf;
            } else {
                clip.keyframes.push(kf);
                clip.keyframes
                    .sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
            }
            Ok((format!("Set keyframe on '{}' at {:.2}s", clip.name, t), None))
        }
        Command::RemoveKeyframe { clip_id, time_sec } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            clip.keyframes.retain(|k| (k.time_sec - time_sec).abs() >= 0.05);
            Ok((format!("Removed keyframe on '{}'", clip.name), None))
        }
        Command::UpdateTextClip {
            clip_id,
            content,
            subtitle,
            template_id,
            accent_color,
            letter_spacing,
            font_family,
            font_size,
            color,
            stroke_color,
            stroke_width,
            bg_color,
            animation,
        } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            if let ClipKind::Text {
                content: ref mut c,
                subtitle: ref mut sub,
                template_id: ref mut tmpl,
                accent_color: ref mut acc,
                letter_spacing: ref mut ls,
                font_family: ref mut ff,
                font_size: ref mut fs,
                color: ref mut col,
                stroke_color: ref mut sc,
                stroke_width: ref mut sw,
                bg_color: ref mut bg,
                animation: ref mut anim,
            } = clip.kind
            {
                if let Some(v) = content {
                    *c = v.clone();
                    clip.name = v.chars().take(24).collect();
                }
                if let Some(v) = subtitle {
                    *sub = v;
                }
                if let Some(v) = template_id {
                    *tmpl = v;
                }
                if let Some(v) = accent_color {
                    *acc = v;
                }
                if let Some(v) = letter_spacing {
                    *ls = v.map(|x| x.clamp(-10.0, 60.0));
                }
                if let Some(v) = font_family {
                    *ff = v;
                }
                if let Some(v) = font_size {
                    *fs = v.clamp(10.0, 240.0);
                }
                if let Some(v) = color {
                    *col = v;
                }
                if let Some(v) = stroke_color {
                    *sc = v;
                }
                if let Some(v) = stroke_width {
                    *sw = v.clamp(0.0, 16.0);
                }
                if let Some(v) = bg_color {
                    *bg = v;
                }
                if let Some(v) = animation {
                    *anim = v;
                }
                Ok((format!("Updated text clip '{}'", clip.name), None))
            } else {
                Err(CoreError::InvalidOperation("not a text clip".into()))
            }
        }
        Command::UpdateEffectClip {
            clip_id,
            effect_id,
            intensity,
            params,
        } => {
            let clip = state
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id.clone()))?;
            if let ClipKind::Effect {
                effect_id: ref mut eid,
                intensity: ref mut inten,
                params: ref mut p,
            } = clip.kind
            {
                if let Some(v) = effect_id {
                    *eid = v;
                }
                if let Some(v) = intensity {
                    *inten = v.clamp(0.0, 2.0);
                }
                if let Some(v) = params {
                    *p = v;
                }
                Ok((format!("Updated effect '{}'", clip.name), None))
            } else {
                Err(CoreError::InvalidOperation("not an effect clip".into()))
            }
        }
        Command::SetPlayhead { sec } => {
            let max_t = state.total_duration_sec().max(0.0);
            state.playhead_sec = sec.clamp(0.0, max_t.max(sec.max(0.0)));
            Ok((format!("Playhead {:.2}s", state.playhead_sec), None))
        }
        Command::SetZoom { px_per_sec } => {
            state.zoom_px_per_sec = px_per_sec.clamp(0.2, 280.0);
            Ok((format!("Zoom {:.1} px/s", state.zoom_px_per_sec), None))
        }
        Command::SelectClip { clip_id } => {
            state.selected_clip_id = clip_id;
            Ok(("Updated selection".to_string(), None))
        }
        Command::Batch { .. }
        | Command::Undo
        | Command::Redo
        | Command::UndoLastAiAction => {
            Err(CoreError::InvalidOperation("meta-command cannot be nested".into()))
        }
    }
}

fn clamp_mask_geometry(geo: MaskGeometry) -> MaskGeometry {
    match geo {
        MaskGeometry::RadialGradient {
            center_x,
            center_y,
            radius_x,
            radius_y,
            rotation_deg,
            feather,
        } => MaskGeometry::RadialGradient {
            center_x: center_x.clamp(-1.5, 1.5),
            center_y: center_y.clamp(-1.5, 1.5),
            radius_x: radius_x.clamp(0.03, 2.0),
            radius_y: radius_y.clamp(0.03, 2.0),
            rotation_deg: rotation_deg.clamp(-180.0, 180.0),
            feather: feather.clamp(0.0, 1.0),
        },
        MaskGeometry::LinearGradient {
            start_x,
            start_y,
            end_x,
            end_y,
            feather,
        } => MaskGeometry::LinearGradient {
            start_x: start_x.clamp(-1.5, 1.5),
            start_y: start_y.clamp(-1.5, 1.5),
            end_x: end_x.clamp(-1.5, 1.5),
            end_y: end_y.clamp(-1.5, 1.5),
            feather: feather.clamp(0.0, 1.0),
        },
        MaskGeometry::LuminanceRange {
            min_luma,
            max_luma,
            smoothness,
        } => {
            let lo = min_luma.clamp(0.0, 1.0);
            let hi = max_luma.clamp(lo, 1.0);
            MaskGeometry::LuminanceRange {
                min_luma: lo,
                max_luma: hi,
                smoothness: smoothness.clamp(0.01, 1.0),
            }
        }
        MaskGeometry::ColorRange {
            target_hex,
            tolerance,
            smoothness,
        } => MaskGeometry::ColorRange {
            target_hex,
            tolerance: tolerance.clamp(0.02, 0.9),
            smoothness: smoothness.clamp(0.01, 0.6),
        },
    }
}

fn clamp_local_adjustments(mut adj: LocalAdjustment) -> LocalAdjustment {
    adj.exposure = adj.exposure.clamp(-2.0, 2.0);
    adj.contrast = adj.contrast.clamp(-1.0, 1.0);
    adj.highlights = adj.highlights.clamp(-1.0, 1.0);
    adj.shadows = adj.shadows.clamp(-1.0, 1.0);
    adj.whites = adj.whites.clamp(-1.0, 1.0);
    adj.blacks = adj.blacks.clamp(-1.0, 1.0);
    adj.temperature = adj.temperature.clamp(-1.0, 1.0);
    adj.tint = adj.tint.clamp(-1.0, 1.0);
    adj.saturation = adj.saturation.clamp(-1.0, 1.0);
    adj.vibrance = adj.vibrance.clamp(-1.0, 1.0);
    adj.clarity = adj.clarity.clamp(-1.0, 1.0);
    adj.dehaze = adj.dehaze.clamp(-1.0, 1.0);
    adj.sharpen = adj.sharpen.clamp(0.0, 1.0);
    adj
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn sample_video_asset() -> MediaAsset {
        MediaAsset {
            id: "asset_1".into(),
            path: "C:/media/sample.mp4".into(),
            name: "sample.mp4".into(),
            kind: MediaKind::Video,
            duration_sec: 12.0,
            width: 1920,
            height: 1080,
            fps: 30.0,
            has_audio: true,
            video_codec: Some("h264".into()),
            audio_codec: Some("aac".into()),
            thumbnail_path: None,
            proxy_path: None,
            proxy_ready: false,
            waveform_peaks: vec![],
            beat_times: vec![],
        }
    }

    #[test]
    fn command_bus_split_trim_and_ai_batch_undo() {
        let mut engine = EditorEngine::new("Test Cut");

        engine
            .dispatch(
                Actor::Human,
                Command::RegisterAsset {
                    asset: sample_video_asset(),
                },
            )
            .unwrap();

        let added = engine
            .dispatch(
                Actor::Human,
                Command::AddMediaClip {
                    track_id: "track_video_1".into(),
                    asset_id: "asset_1".into(),
                    start_sec: 0.0,
                    duration_sec: Some(10.0),
                    source_start_sec: Some(0.0),
                    name: None,
                },
            )
            .unwrap();
        let clip_id = added.created_id.unwrap();
        assert_eq!(engine.state().clips.len(), 1);

        // AI performs a batch: split clip, extend effect, add text
        let ai_actor = Actor::Ai {
            client: Some("test-agent".into()),
        };
        engine
            .dispatch(
                ai_actor,
                Command::Batch {
                    label: "AI rough cut & polish".into(),
                    commands: vec![
                        Command::SplitClip {
                            clip_id: clip_id.clone(),
                            at_sec: 4.0,
                        },
                        Command::AddEffectClip {
                            track_id: "track_effect_1".into(),
                            effect_id: "rgb_glitch".into(),
                            name: "RGB Glitch".into(),
                            start_sec: 3.5,
                            duration_sec: 5.0,
                            intensity: Some(0.9),
                            params: BTreeMap::new(),
                        },
                        Command::AddTextClip {
                            track_id: "track_text_1".into(),
                            content: "INTRO".into(),
                            start_sec: 0.5,
                            duration_sec: 3.0,
                            subtitle: None,
                            template_id: None,
                            accent_color: None,
                            letter_spacing: None,
                            font_size: Some(64.0),
                            color: None,
                            bg_color: None,
                            animation: Some("pop".into()),
                        },
                    ],
                },
            )
            .unwrap();

        assert_eq!(engine.state().clips.len(), 4);
        assert!(engine.can_undo_ai());

        // Single UndoLastAiAction reverts the entire AI batch while keeping the human's clip
        engine
            .dispatch(Actor::Human, Command::UndoLastAiAction)
            .unwrap();
        assert_eq!(engine.state().clips.len(), 1);
        assert!((engine.state().clips[0].duration_sec - 10.0).abs() < 0.001);
        assert!(!engine.can_undo_ai());
    }

    #[test]
    fn extend_effect_and_text_freely_beyond_video() {
        let mut engine = EditorEngine::new("Extend Test");
        let fx = engine
            .dispatch(
                Actor::Human,
                Command::AddEffectClip {
                    track_id: "track_effect_1".into(),
                    effect_id: "bloom".into(),
                    name: "Cinema Bloom".into(),
                    start_sec: 1.0,
                    duration_sec: 3.0,
                    intensity: Some(0.8),
                    params: BTreeMap::new(),
                },
            )
            .unwrap();
        let fx_id = fx.created_id.unwrap();

        engine
            .dispatch(
                Actor::Human,
                Command::TrimClipEnd {
                    clip_id: fx_id.clone(),
                    delta_sec: 15.0,
                },
            )
            .unwrap();
        assert!((engine.state().clip_by_id(&fx_id).unwrap().duration_sec - 18.0).abs() < 0.001);

        engine
            .dispatch(
                Actor::Human,
                Command::TrimClipStart {
                    clip_id: fx_id.clone(),
                    delta_sec: -0.5,
                },
            )
            .unwrap();
        let updated = engine.state().clip_by_id(&fx_id).unwrap();
        assert!((updated.start_sec - 0.5).abs() < 0.001);
        assert!((updated.duration_sec - 18.5).abs() < 0.001);
    }

    #[test]
    fn multi_tool_ai_turn_rollback_and_long_movie_duration() {
        let mut engine = EditorEngine::new("Long Movie + AI Turn");
        let mut movie = sample_video_asset();
        movie.id = "movie_1".into();
        movie.duration_sec = 12_600.0; // 3.5 hours
        engine
            .dispatch(Actor::Human, Command::RegisterAsset { asset: movie })
            .unwrap();

        let added = engine
            .dispatch(
                Actor::Human,
                Command::AddMediaClip {
                    track_id: "track_video_1".into(),
                    asset_id: "movie_1".into(),
                    start_sec: 0.0,
                    duration_sec: None,
                    source_start_sec: Some(0.0),
                    name: None,
                },
            )
            .unwrap();
        let clip_id = added.created_id.unwrap();
        assert!(
            (engine.state().clip_by_id(&clip_id).unwrap().duration_sec - 12_600.0).abs() < 0.001,
            "3.5h movie should not be truncated at 7200s"
        );

        let ai_turn = Actor::Ai {
            client: Some("ai_turn:t1".into()),
        };
        engine
            .dispatch(
                ai_turn.clone(),
                Command::SplitClip {
                    clip_id: clip_id.clone(),
                    at_sec: 600.0,
                },
            )
            .unwrap();
        engine
            .dispatch(
                ai_turn.clone(),
                Command::AddTextClip {
                    track_id: "track_text_1".into(),
                    content: "Part 1".into(),
                    start_sec: 0.0,
                    duration_sec: 5.0,
                    subtitle: None,
                    template_id: None,
                    accent_color: None,
                    letter_spacing: None,
                    font_size: None,
                    color: None,
                    bg_color: None,
                    animation: None,
                },
            )
            .unwrap();
        engine
            .dispatch(
                ai_turn,
                Command::AddEffectClip {
                    track_id: "track_effect_1".into(),
                    effect_id: "bloom".into(),
                    name: "Bloom".into(),
                    start_sec: 1.0,
                    duration_sec: 4.0,
                    intensity: None,
                    params: BTreeMap::new(),
                },
            )
            .unwrap();
        assert_eq!(engine.state().clips.len(), 4);

        // Human edit after the AI turn
        let human_txt = engine
            .dispatch(
                Actor::Human,
                Command::AddTextClip {
                    track_id: "track_text_1".into(),
                    content: "Human Note".into(),
                    start_sec: 10.0,
                    duration_sec: 3.0,
                    subtitle: None,
                    template_id: None,
                    accent_color: None,
                    letter_spacing: None,
                    font_size: None,
                    color: None,
                    bg_color: None,
                    animation: None,
                },
            )
            .unwrap();
        assert!(human_txt.created_id.is_some());
        assert_eq!(engine.state().clips.len(), 5);

        // Undo AI turn: reverts all 3 AI steps at once AND preserves Human edit on redo stack
        let rolled = engine
            .dispatch(Actor::Human, Command::UndoLastAiAction)
            .unwrap();
        assert_eq!(engine.state().clips.len(), 1);
        assert!(rolled.can_redo);
        assert!(!rolled.can_undo_ai);
    }

    #[test]
    fn adjustment_mask_crud_and_undo_redo() {
        let mut engine = EditorEngine::new("LR Masking Test");
        engine
            .dispatch(
                Actor::Human,
                Command::RegisterAsset {
                    asset: sample_video_asset(),
                },
            )
            .unwrap();
        let added = engine
            .dispatch(
                Actor::Human,
                Command::AddMediaClip {
                    track_id: "track_video_1".into(),
                    asset_id: "asset_1".into(),
                    start_sec: 0.0,
                    duration_sec: Some(6.0),
                    source_start_sec: Some(0.0),
                    name: None,
                },
            )
            .unwrap();
        let clip_id = added.created_id.unwrap();

        let radial = engine
            .dispatch(
                Actor::Human,
                Command::AddAdjustmentMask {
                    clip_id: clip_id.clone(),
                    name: "Subject Pop".into(),
                    geometry: MaskGeometry::RadialGradient {
                        center_x: 0.0,
                        center_y: -0.1,
                        radius_x: 0.4,
                        radius_y: 0.5,
                        rotation_deg: 0.0,
                        feather: 0.65,
                    },
                    invert: Some(false),
                    amount: Some(1.0),
                    adjustments: Some(LocalAdjustment {
                        exposure: 0.4,
                        clarity: 0.3,
                        ..Default::default()
                    }),
                },
            )
            .unwrap();
        let mask_id = radial.created_id.unwrap();
        assert_eq!(
            engine.state().clip_by_id(&clip_id).unwrap().adjustment_masks.len(),
            1
        );

        engine
            .dispatch(
                Actor::Human,
                Command::UpdateAdjustmentMask {
                    clip_id: clip_id.clone(),
                    mask_id: mask_id.clone(),
                    name: Some("Sky Darken".into()),
                    enabled: Some(true),
                    invert: Some(true),
                    amount: Some(0.9),
                    geometry: None,
                    adjustments: Some(LocalAdjustment {
                        exposure: -0.5,
                        dehaze: 0.4,
                        ..Default::default()
                    }),
                },
            )
            .unwrap();
        let m = &engine.state().clip_by_id(&clip_id).unwrap().adjustment_masks[0];
        assert!(m.invert);
        assert_eq!(m.name, "Sky Darken");
        assert!((m.adjustments.dehaze - 0.4).abs() < 0.001);

        engine
            .dispatch(
                Actor::Human,
                Command::RemoveAdjustmentMask {
                    clip_id: clip_id.clone(),
                    mask_id,
                },
            )
            .unwrap();
        assert!(engine
            .state()
            .clip_by_id(&clip_id)
            .unwrap()
            .adjustment_masks
            .is_empty());

        engine.dispatch(Actor::Human, Command::Undo).unwrap();
        assert_eq!(
            engine.state().clip_by_id(&clip_id).unwrap().adjustment_masks.len(),
            1
        );
    }

    #[test]
    fn adjustment_layer_speed_ramp_lock_duration_and_eq() {
        let mut engine = EditorEngine::new("Pro Features Test");
        engine
            .dispatch(
                Actor::Human,
                Command::RegisterAsset {
                    asset: sample_video_asset(),
                },
            )
            .unwrap();

        let c1 = engine
            .dispatch(
                Actor::Human,
                Command::AddMediaClip {
                    track_id: "track_video_1".into(),
                    asset_id: "asset_1".into(),
                    start_sec: 0.0,
                    duration_sec: Some(4.0),
                    source_start_sec: Some(0.0),
                    name: None,
                },
            )
            .unwrap()
            .created_id
            .unwrap();

        let c2 = engine
            .dispatch(
                Actor::Human,
                Command::AddMediaClip {
                    track_id: "track_video_1".into(),
                    asset_id: "asset_1".into(),
                    start_sec: 4.0,
                    duration_sec: Some(4.0),
                    source_start_sec: Some(4.0),
                    name: None,
                },
            )
            .unwrap()
            .created_id
            .unwrap();

        // Lock-duration speed: slowing c1 to 0.75x with keep_duration=true keeps c2 at 4.0s
        engine
            .dispatch(
                Actor::Human,
                Command::SetClipSpeed {
                    clip_id: c1.clone(),
                    speed: 0.75,
                    reversed: None,
                    keep_duration: Some(true),
                },
            )
            .unwrap();
        assert!((engine.state().clip_by_id(&c1).unwrap().duration_sec - 4.0).abs() < 0.001);
        assert!((engine.state().clip_by_id(&c2).unwrap().start_sec - 4.0).abs() < 0.001);

        // Speed ramp
        engine
            .dispatch(
                Actor::Human,
                Command::SetClipSpeedRamp {
                    clip_id: c1.clone(),
                    points: vec![
                        SpeedPoint {
                            time_norm: 0.0,
                            speed: 2.5,
                        },
                        SpeedPoint {
                            time_norm: 0.5,
                            speed: 0.4,
                        },
                        SpeedPoint {
                            time_norm: 1.0,
                            speed: 1.5,
                        },
                    ],
                    keep_duration: Some(true),
                },
            )
            .unwrap();

        // Audio EQ & ducking
        engine
            .dispatch(
                Actor::Human,
                Command::SetClipAudio {
                    clip_id: c1.clone(),
                    volume: Some(0.9),
                    fade_in_sec: None,
                    fade_out_sec: None,
                    eq_low_db: Some(3.5),
                    eq_mid_db: Some(-2.0),
                    eq_high_db: Some(2.0),
                    duck_regions: Some(vec![DuckRegion {
                        start_sec: 1.0,
                        end_sec: 2.5,
                        gain: 0.25,
                    }]),
                },
            )
            .unwrap();

        // Adjustment Layer
        let adj = engine
            .dispatch(
                Actor::Human,
                Command::AddAdjustmentClip {
                    track_id: "track_effect_1".into(),
                    start_sec: 0.0,
                    duration_sec: 8.0,
                    name: Some("Master Film Grade".into()),
                },
            )
            .unwrap()
            .created_id
            .unwrap();
        assert!(matches!(
            engine.state().clip_by_id(&adj).unwrap().kind,
            ClipKind::Adjustment {}
        ));
    }
}
