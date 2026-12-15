use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Actor {
    Human,
    Ai {
        #[serde(default)]
        client: Option<String>,
    },
}

impl Actor {
    pub fn is_ai(&self) -> bool {
        matches!(self, Actor::Ai { .. })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MediaKind {
    Video,
    Image,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct MediaAsset {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: MediaKind,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    #[serde(default)]
    pub video_codec: Option<String>,
    #[serde(default)]
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub thumbnail_path: Option<String>,
    #[serde(default)]
    pub proxy_path: Option<String>,
    #[serde(default)]
    pub proxy_ready: bool,
    #[serde(default)]
    pub waveform_peaks: Vec<f32>,
    #[serde(default)]
    pub beat_times: Vec<f64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Video,
    Overlay,
    Text,
    Effect,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default = "default_true")]
    pub visible: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct Transform {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default = "default_one")]
    pub scale: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default = "default_blend")]
    pub blend_mode: String,
    #[serde(default)]
    pub motion_blur: f64,
}

fn default_one() -> f64 {
    1.0
}

fn default_blend() -> String {
    "normal".to_string()
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale: 1.0,
            rotation_deg: 0.0,
            flip_h: false,
            flip_v: false,
            opacity: 1.0,
            blend_mode: "normal".to_string(),
            motion_blur: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Default)]
pub struct HslAdjust {
    #[serde(default)]
    pub hue: f64,
    #[serde(default)]
    pub sat: f64,
    #[serde(default)]
    pub lum: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Default)]
pub struct HslMixer {
    #[serde(default)]
    pub red: HslAdjust,
    #[serde(default)]
    pub orange: HslAdjust,
    #[serde(default)]
    pub yellow: HslAdjust,
    #[serde(default)]
    pub green: HslAdjust,
    #[serde(default)]
    pub aqua: HslAdjust,
    #[serde(default)]
    pub blue: HslAdjust,
    #[serde(default)]
    pub purple: HslAdjust,
    #[serde(default)]
    pub magenta: HslAdjust,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct ColorGrade {
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub highlights: f64,
    #[serde(default)]
    pub shadows: f64,
    #[serde(default)]
    pub whites: f64,
    #[serde(default)]
    pub blacks: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
    #[serde(default)]
    pub vibrance: f64,
    #[serde(default)]
    pub clarity: f64,
    #[serde(default)]
    pub dehaze: f64,
    #[serde(default)]
    pub vignette: f64,
    #[serde(default)]
    pub sharpen: f64,
    #[serde(default)]
    pub fade: f64,
    #[serde(default)]
    pub lut_path: Option<String>,
    #[serde(default = "default_one")]
    pub lut_intensity: f64,
    #[serde(default)]
    pub hsl: HslMixer,
    #[serde(default)]
    pub lift: [f64; 3],
    #[serde(default)]
    pub gamma: [f64; 3],
    #[serde(default)]
    pub gain: [f64; 3],
    #[serde(default = "default_luma_curve")]
    pub luma_curve: [f64; 5],
}

pub fn default_luma_curve() -> [f64; 5] {
    [0.0, 0.25, 0.5, 0.75, 1.0]
}

impl Default for ColorGrade {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 0.0,
            saturation: 0.0,
            exposure: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            whites: 0.0,
            blacks: 0.0,
            temperature: 0.0,
            tint: 0.0,
            vibrance: 0.0,
            clarity: 0.0,
            dehaze: 0.0,
            vignette: 0.0,
            sharpen: 0.0,
            fade: 0.0,
            lut_path: None,
            lut_intensity: 1.0,
            hsl: HslMixer::default(),
            lift: [0.0, 0.0, 0.0],
            gamma: [0.0, 0.0, 0.0],
            gain: [0.0, 0.0, 0.0],
            luma_curve: default_luma_curve(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MaskGeometry {
    RadialGradient {
        #[serde(default)]
        center_x: f64,
        #[serde(default)]
        center_y: f64,
        #[serde(default = "default_radial_radius")]
        radius_x: f64,
        #[serde(default = "default_radial_radius")]
        radius_y: f64,
        #[serde(default)]
        rotation_deg: f64,
        #[serde(default = "default_mask_feather")]
        feather: f64,
    },
    LinearGradient {
        #[serde(default)]
        start_x: f64,
        #[serde(default = "default_linear_start_y")]
        start_y: f64,
        #[serde(default)]
        end_x: f64,
        #[serde(default = "default_linear_end_y")]
        end_y: f64,
        #[serde(default = "default_mask_feather")]
        feather: f64,
    },
    LuminanceRange {
        #[serde(default = "default_luma_min")]
        min_luma: f64,
        #[serde(default = "default_one")]
        max_luma: f64,
        #[serde(default = "default_range_smooth")]
        smoothness: f64,
    },
    ColorRange {
        #[serde(default = "default_target_hex")]
        target_hex: String,
        #[serde(default = "default_color_tolerance")]
        tolerance: f64,
        #[serde(default = "default_range_smooth")]
        smoothness: f64,
    },
}

fn default_radial_radius() -> f64 {
    0.45
}
fn default_mask_feather() -> f64 {
    0.55
}
fn default_linear_start_y() -> f64 {
    -0.8
}
fn default_linear_end_y() -> f64 {
    0.2
}
fn default_luma_min() -> f64 {
    0.45
}
fn default_range_smooth() -> f64 {
    0.22
}
fn default_target_hex() -> String {
    "#3B82F6".to_string()
}
fn default_color_tolerance() -> f64 {
    0.28
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Default)]
pub struct LocalAdjustment {
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub highlights: f64,
    #[serde(default)]
    pub shadows: f64,
    #[serde(default)]
    pub whites: f64,
    #[serde(default)]
    pub blacks: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub vibrance: f64,
    #[serde(default)]
    pub clarity: f64,
    #[serde(default)]
    pub dehaze: f64,
    #[serde(default)]
    pub sharpen: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct AdjustmentMask {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub invert: bool,
    #[serde(default = "default_one")]
    pub amount: f64,
    pub geometry: MaskGeometry,
    #[serde(default)]
    pub adjustments: LocalAdjustment,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct ChromaKey {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_chroma_color")]
    pub key_color: String,
    #[serde(default = "default_chroma_sim")]
    pub similarity: f64,
    #[serde(default = "default_chroma_smooth")]
    pub smoothness: f64,
    #[serde(default = "default_chroma_spill")]
    pub spill_suppression: f64,
}

fn default_chroma_color() -> String {
    "#00FF00".to_string()
}
fn default_chroma_sim() -> f64 {
    0.32
}
fn default_chroma_smooth() -> f64 {
    0.08
}
fn default_chroma_spill() -> f64 {
    0.5
}

impl Default for ChromaKey {
    fn default() -> Self {
        Self {
            enabled: false,
            key_color: default_chroma_color(),
            similarity: default_chroma_sim(),
            smoothness: default_chroma_smooth(),
            spill_suppression: default_chroma_spill(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct MaskConfig {
    #[serde(default = "default_mask_shape")]
    pub shape: String,
    #[serde(default)]
    pub center_x: f64,
    #[serde(default)]
    pub center_y: f64,
    #[serde(default = "default_mask_size")]
    pub width: f64,
    #[serde(default = "default_mask_size")]
    pub height: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default)]
    pub feather: f64,
    #[serde(default)]
    pub invert: bool,
}

fn default_mask_shape() -> String {
    "none".to_string()
}
fn default_mask_size() -> f64 {
    0.7
}

impl Default for MaskConfig {
    fn default() -> Self {
        Self {
            shape: default_mask_shape(),
            center_x: 0.0,
            center_y: 0.0,
            width: default_mask_size(),
            height: default_mask_size(),
            rotation_deg: 0.0,
            feather: 0.0,
            invert: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct TransitionSpec {
    pub transition_id: String,
    pub duration_sec: f64,
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct Keyframe {
    pub time_sec: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation_deg: f64,
    pub opacity: f64,
    #[serde(default = "default_easing")]
    pub easing: String,
}

fn default_easing() -> String {
    "ease_in_out".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct SpeedPoint {
    pub time_norm: f64,
    pub speed: f64,
}

pub fn average_ramp_speed(points: &[SpeedPoint], fallback: f64) -> f64 {
    if points.is_empty() {
        return fallback.clamp(0.1, 10.0);
    }
    let mut sorted = points.to_vec();
    sorted.sort_by(|a, b| a.time_norm.total_cmp(&b.time_norm));
    if sorted.len() == 1 {
        return sorted[0].speed.clamp(0.1, 10.0);
    }
    let mut area = 0.0;
    if sorted[0].time_norm > 0.0 {
        area += sorted[0].time_norm * sorted[0].speed.clamp(0.1, 10.0);
    }
    for w in sorted.windows(2) {
        let dt = (w[1].time_norm - w[0].time_norm).max(0.0);
        let s0 = w[0].speed.clamp(0.1, 10.0);
        let s1 = w[1].speed.clamp(0.1, 10.0);
        area += dt * 0.5 * (s0 + s1);
    }
    let last = &sorted[sorted.len() - 1];
    if last.time_norm < 1.0 {
        area += (1.0 - last.time_norm) * last.speed.clamp(0.1, 10.0);
    }
    area.clamp(0.1, 10.0)
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct DuckRegion {
    pub start_sec: f64,
    pub end_sec: f64,
    pub gain: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClipKind {
    Media {
        asset_id: String,
        #[serde(default)]
        source_start_sec: f64,
        #[serde(default = "default_one")]
        speed: f64,
        #[serde(default)]
        speed_points: Vec<SpeedPoint>,
        #[serde(default)]
        reversed: bool,
        #[serde(default = "default_one")]
        volume: f64,
        #[serde(default)]
        fade_in_sec: f64,
        #[serde(default)]
        fade_out_sec: f64,
        #[serde(default)]
        eq_low_db: f64,
        #[serde(default)]
        eq_mid_db: f64,
        #[serde(default)]
        eq_high_db: f64,
        #[serde(default)]
        duck_regions: Vec<DuckRegion>,
    },
    Text {
        content: String,
        #[serde(default)]
        subtitle: Option<String>,
        #[serde(default)]
        template_id: Option<String>,
        #[serde(default)]
        accent_color: Option<String>,
        #[serde(default)]
        letter_spacing: Option<f64>,
        #[serde(default = "default_font_family")]
        font_family: String,
        #[serde(default = "default_font_size")]
        font_size: f64,
        #[serde(default = "default_white")]
        color: String,
        #[serde(default = "default_black")]
        stroke_color: String,
        #[serde(default)]
        stroke_width: f64,
        #[serde(default)]
        bg_color: Option<String>,
        #[serde(default = "default_none")]
        animation: String,
    },
    Effect {
        effect_id: String,
        #[serde(default = "default_one")]
        intensity: f64,
        #[serde(default)]
        params: BTreeMap<String, f64>,
    },
    Adjustment {},
}

fn default_font_family() -> String {
    "Inter".to_string()
}
fn default_font_size() -> f64 {
    54.0
}
fn default_white() -> String {
    "#FFFFFF".to_string()
}
fn default_black() -> String {
    "#000000".to_string()
}
fn default_none() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct Clip {
    pub id: String,
    pub track_id: String,
    pub name: String,
    pub start_sec: f64,
    pub duration_sec: f64,
    pub kind: ClipKind,
    #[serde(default)]
    pub transform: Transform,
    #[serde(default)]
    pub color: ColorGrade,
    #[serde(default)]
    pub chroma_key: ChromaKey,
    #[serde(default)]
    pub mask: MaskConfig,
    #[serde(default)]
    pub adjustment_masks: Vec<AdjustmentMask>,
    #[serde(default)]
    pub transition_out: Option<TransitionSpec>,
    #[serde(default)]
    pub keyframes: Vec<Keyframe>,
}

impl Clip {
    pub fn end_sec(&self) -> f64 {
        self.start_sec + self.duration_sec
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub background_color: String,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30.0,
            background_color: "#000000".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct ActionLogEntry {
    pub id: String,
    pub timestamp: DateTime<Utc>,
    pub actor: Actor,
    pub command_name: String,
    pub summary: String,
    #[serde(default)]
    pub batch_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
pub struct ProjectState {
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub playhead_sec: f64,
    pub zoom_px_per_sec: f64,
    #[serde(default)]
    pub selected_clip_id: Option<String>,
    pub settings: ProjectSettings,
    pub assets: Vec<MediaAsset>,
    pub tracks: Vec<Track>,
    pub clips: Vec<Clip>,
}

impl ProjectState {
    pub fn new(name: impl Into<String>, settings: ProjectSettings) -> Self {
        Self {
            id: format!("proj_{}", Uuid::new_v4().simple()),
            name: name.into(),
            revision: 1,
            playhead_sec: 0.0,
            zoom_px_per_sec: 72.0,
            selected_clip_id: None,
            settings,
            assets: Vec::new(),
            tracks: vec![
                Track {
                    id: "track_video_1".to_string(),
                    name: "Video 1".to_string(),
                    kind: TrackKind::Video,
                    muted: false,
                    locked: false,
                    visible: true,
                },
                Track {
                    id: "track_overlay_1".to_string(),
                    name: "Overlay 1".to_string(),
                    kind: TrackKind::Overlay,
                    muted: false,
                    locked: false,
                    visible: true,
                },
                Track {
                    id: "track_text_1".to_string(),
                    name: "Text 1".to_string(),
                    kind: TrackKind::Text,
                    muted: false,
                    locked: false,
                    visible: true,
                },
                Track {
                    id: "track_effect_1".to_string(),
                    name: "Effects 1".to_string(),
                    kind: TrackKind::Effect,
                    muted: false,
                    locked: false,
                    visible: true,
                },
                Track {
                    id: "track_audio_1".to_string(),
                    name: "Audio 1".to_string(),
                    kind: TrackKind::Audio,
                    muted: false,
                    locked: false,
                    visible: true,
                },
            ],
            clips: Vec::new(),
        }
    }

    pub fn total_duration_sec(&self) -> f64 {
        self.clips
            .iter()
            .map(|c| c.end_sec())
            .fold(0.0_f64, f64::max)
    }

    pub fn asset_by_id(&self, id: &str) -> Option<&MediaAsset> {
        self.assets.iter().find(|a| a.id == id)
    }

    pub fn track_by_id(&self, id: &str) -> Option<&Track> {
        self.tracks.iter().find(|t| t.id == id)
    }

    pub fn clip_by_id(&self, id: &str) -> Option<&Clip> {
        self.clips.iter().find(|c| c.id == id)
    }
}
