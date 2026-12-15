use crate::model::*;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Unified command bus shared 1:1 between the Desktop GUI, CLI, and AI MCP server.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "command", rename_all = "snake_case")]
pub enum Command {
    NewProject {
        name: String,
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
        #[serde(default)]
        fps: Option<f64>,
    },
    RenameProject {
        name: String,
    },
    SetProjectSettings {
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
        #[serde(default)]
        fps: Option<f64>,
        #[serde(default)]
        background_color: Option<String>,
    },
    RegisterAsset {
        asset: MediaAsset,
    },
    RemoveAsset {
        asset_id: String,
    },
    UpdateAssetProxy {
        asset_id: String,
        proxy_path: Option<String>,
    },
    UpdateAssetThumbnail {
        asset_id: String,
        thumbnail_path: String,
    },
    UpdateAssetWaveform {
        asset_id: String,
        waveform_peaks: Vec<f32>,
    },
    UpdateAssetBeats {
        asset_id: String,
        beat_times: Vec<f64>,
    },
    AddTrack {
        name: String,
        kind: TrackKind,
    },
    ToggleTrackMute {
        track_id: String,
    },
    ToggleTrackLock {
        track_id: String,
    },
    AddMediaClip {
        track_id: String,
        asset_id: String,
        start_sec: f64,
        #[serde(default)]
        duration_sec: Option<f64>,
        #[serde(default)]
        source_start_sec: Option<f64>,
        #[serde(default)]
        name: Option<String>,
    },
    AddTextClip {
        track_id: String,
        content: String,
        start_sec: f64,
        duration_sec: f64,
        #[serde(default)]
        subtitle: Option<String>,
        #[serde(default)]
        template_id: Option<String>,
        #[serde(default)]
        accent_color: Option<String>,
        #[serde(default)]
        letter_spacing: Option<f64>,
        #[serde(default)]
        font_size: Option<f64>,
        #[serde(default)]
        color: Option<String>,
        #[serde(default)]
        bg_color: Option<String>,
        #[serde(default)]
        animation: Option<String>,
    },
    AddAdjustmentClip {
        track_id: String,
        start_sec: f64,
        duration_sec: f64,
        #[serde(default)]
        name: Option<String>,
    },
    AddEffectClip {
        track_id: String,
        effect_id: String,
        name: String,
        start_sec: f64,
        duration_sec: f64,
        #[serde(default)]
        intensity: Option<f64>,
        #[serde(default)]
        params: BTreeMap<String, f64>,
    },
    MoveClip {
        clip_id: String,
        #[serde(default)]
        track_id: Option<String>,
        start_sec: f64,
    },
    TrimClipStart {
        clip_id: String,
        delta_sec: f64,
    },
    TrimClipEnd {
        clip_id: String,
        delta_sec: f64,
    },
    SplitClip {
        clip_id: String,
        at_sec: f64,
    },
    DeleteClip {
        clip_id: String,
    },
    DuplicateClip {
        clip_id: String,
    },
    SetClipSpeed {
        clip_id: String,
        speed: f64,
        #[serde(default)]
        reversed: Option<bool>,
        #[serde(default)]
        keep_duration: Option<bool>,
    },
    SetClipSpeedRamp {
        clip_id: String,
        points: Vec<SpeedPoint>,
        #[serde(default)]
        keep_duration: Option<bool>,
    },
    SetClipAudio {
        clip_id: String,
        #[serde(default)]
        volume: Option<f64>,
        #[serde(default)]
        fade_in_sec: Option<f64>,
        #[serde(default)]
        fade_out_sec: Option<f64>,
        #[serde(default)]
        eq_low_db: Option<f64>,
        #[serde(default)]
        eq_mid_db: Option<f64>,
        #[serde(default)]
        eq_high_db: Option<f64>,
        #[serde(default)]
        duck_regions: Option<Vec<DuckRegion>>,
    },
    SetClipTransform {
        clip_id: String,
        transform: Transform,
    },
    SetClipColor {
        clip_id: String,
        color: ColorGrade,
    },
    SetClipChromaKey {
        clip_id: String,
        chroma_key: ChromaKey,
    },
    SetClipMask {
        clip_id: String,
        mask: MaskConfig,
    },
    AddAdjustmentMask {
        clip_id: String,
        name: String,
        geometry: MaskGeometry,
        #[serde(default)]
        invert: Option<bool>,
        #[serde(default)]
        amount: Option<f64>,
        #[serde(default)]
        adjustments: Option<LocalAdjustment>,
    },
    UpdateAdjustmentMask {
        clip_id: String,
        mask_id: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        enabled: Option<bool>,
        #[serde(default)]
        invert: Option<bool>,
        #[serde(default)]
        amount: Option<f64>,
        #[serde(default)]
        geometry: Option<MaskGeometry>,
        #[serde(default)]
        adjustments: Option<LocalAdjustment>,
    },
    RemoveAdjustmentMask {
        clip_id: String,
        mask_id: String,
    },
    SetClipTransition {
        clip_id: String,
        transition: Option<TransitionSpec>,
    },
    UpsertKeyframe {
        clip_id: String,
        keyframe: Keyframe,
    },
    RemoveKeyframe {
        clip_id: String,
        time_sec: f64,
    },
    UpdateTextClip {
        clip_id: String,
        #[serde(default)]
        content: Option<String>,
        #[serde(default)]
        subtitle: Option<Option<String>>,
        #[serde(default)]
        template_id: Option<Option<String>>,
        #[serde(default)]
        accent_color: Option<Option<String>>,
        #[serde(default)]
        letter_spacing: Option<Option<f64>>,
        #[serde(default)]
        font_family: Option<String>,
        #[serde(default)]
        font_size: Option<f64>,
        #[serde(default)]
        color: Option<String>,
        #[serde(default)]
        stroke_color: Option<String>,
        #[serde(default)]
        stroke_width: Option<f64>,
        #[serde(default)]
        bg_color: Option<Option<String>>,
        #[serde(default)]
        animation: Option<String>,
    },
    UpdateEffectClip {
        clip_id: String,
        #[serde(default)]
        effect_id: Option<String>,
        #[serde(default)]
        intensity: Option<f64>,
        #[serde(default)]
        params: Option<BTreeMap<String, f64>>,
    },
    SetPlayhead {
        sec: f64,
    },
    SetZoom {
        px_per_sec: f64,
    },
    SelectClip {
        clip_id: Option<String>,
    },
    Batch {
        label: String,
        commands: Vec<Command>,
    },
    Undo,
    Redo,
    UndoLastAiAction,
}

impl Command {
    pub fn name(&self) -> &'static str {
        match self {
            Command::NewProject { .. } => "new_project",
            Command::RenameProject { .. } => "rename_project",
            Command::SetProjectSettings { .. } => "set_project_settings",
            Command::RegisterAsset { .. } => "register_asset",
            Command::RemoveAsset { .. } => "remove_asset",
            Command::UpdateAssetProxy { .. } => "update_asset_proxy",
            Command::UpdateAssetThumbnail { .. } => "update_asset_thumbnail",
            Command::UpdateAssetWaveform { .. } => "update_asset_waveform",
            Command::UpdateAssetBeats { .. } => "update_asset_beats",
            Command::AddTrack { .. } => "add_track",
            Command::ToggleTrackMute { .. } => "toggle_track_mute",
            Command::ToggleTrackLock { .. } => "toggle_track_lock",
            Command::AddMediaClip { .. } => "add_media_clip",
            Command::AddTextClip { .. } => "add_text_clip",
            Command::AddAdjustmentClip { .. } => "add_adjustment_clip",
            Command::AddEffectClip { .. } => "add_effect_clip",
            Command::MoveClip { .. } => "move_clip",
            Command::TrimClipStart { .. } => "trim_clip_start",
            Command::TrimClipEnd { .. } => "trim_clip_end",
            Command::SplitClip { .. } => "split_clip",
            Command::DeleteClip { .. } => "delete_clip",
            Command::DuplicateClip { .. } => "duplicate_clip",
            Command::SetClipSpeed { .. } => "set_clip_speed",
            Command::SetClipSpeedRamp { .. } => "set_clip_speed_ramp",
            Command::SetClipAudio { .. } => "set_clip_audio",
            Command::SetClipTransform { .. } => "set_clip_transform",
            Command::SetClipColor { .. } => "set_clip_color",
            Command::SetClipChromaKey { .. } => "set_clip_chroma_key",
            Command::SetClipMask { .. } => "set_clip_mask",
            Command::AddAdjustmentMask { .. } => "add_adjustment_mask",
            Command::UpdateAdjustmentMask { .. } => "update_adjustment_mask",
            Command::RemoveAdjustmentMask { .. } => "remove_adjustment_mask",
            Command::SetClipTransition { .. } => "set_clip_transition",
            Command::UpsertKeyframe { .. } => "upsert_keyframe",
            Command::RemoveKeyframe { .. } => "remove_keyframe",
            Command::UpdateTextClip { .. } => "update_text_clip",
            Command::UpdateEffectClip { .. } => "update_effect_clip",
            Command::SetPlayhead { .. } => "set_playhead",
            Command::SetZoom { .. } => "set_zoom",
            Command::SelectClip { .. } => "select_clip",
            Command::Batch { .. } => "batch",
            Command::Undo => "undo",
            Command::Redo => "redo",
            Command::UndoLastAiAction => "undo_last_ai_action",
        }
    }

    pub fn is_ephemeral_ui_command(&self) -> bool {
        matches!(
            self,
            Command::SetPlayhead { .. }
                | Command::SetZoom { .. }
                | Command::SelectClip { .. }
                | Command::UpdateAssetProxy { .. }
                | Command::UpdateAssetThumbnail { .. }
                | Command::UpdateAssetWaveform { .. }
                | Command::UpdateAssetBeats { .. }
        )
    }
}
