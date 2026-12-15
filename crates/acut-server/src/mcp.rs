use crate::runtime::{AppRuntime, StateEnvelope};
use crate::sfx::SFX_IDS;
use acut_core::{
    default_luma_curve, Actor, ChromaKey, ClipKind, ColorGrade, Command, DispatchResult,
    DuckRegion, Keyframe, LocalAdjustment, MaskConfig, MaskGeometry, ProjectState, SpeedPoint,
    TrackKind, TransitionSpec,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
}

impl JsonRpcResponse {
    pub fn ok(id: Option<Value>, result: Value) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: Option<Value>, code: i32, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0".to_string(),
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
            }),
        }
    }
}

pub const EFFECT_IDS: &[&str] = &[
    "bloom",
    "halation",
    "radial_blur",
    "motion_blur",
    "chromatic",
    "rgb_glitch",
    "vhs",
    "crt",
    "fisheye",
    "prism",
    "blur",
    "vignette",
    "grain",
    "neon_edge",
    "camera_shake",
    "letterbox",
    "anamorphic_flare",
    "light_leaks",
    "orton_glow",
    "tilt_shift",
    "film_weave",
    "color_isolation",
    "duotone",
    "thermal",
    "halftone",
    "underwater",
];

pub const TRANSITION_IDS: &[&str] = &[
    "crossfade",
    "directional_wipe",
    "circle_open",
    "cross_zoom",
    "dreamy_zoom",
    "radial",
    "swirl",
    "glitch_displace",
    "burn",
    "pixelize",
    "cube_spin",
    "page_curl",
    "whip_pan_left",
    "whip_pan_right",
    "whip_pan_up",
    "whip_pan_down",
    "flash_white",
    "light_leak_sweep",
    "luma_fade",
    "spin_blur",
    "shutter_blinds",
    "morph_ripple",
    "glitch_slice",
    "split_push",
];

pub const FILTER_IDS: &[&str] = &[
    "builtin:teal_orange",
    "builtin:kodak_2383",
    "builtin:bleach_bypass",
    "builtin:blockbuster_gold",
    "builtin:cyber_neon",
    "builtin:kodak_portra",
    "builtin:cinestill_800t",
    "builtin:fuji_velvia",
    "builtin:fuji_eterna",
    "builtin:vintage_16mm",
    "builtin:moody_matte",
    "builtin:golden_hour",
    "builtin:arctic_cold",
    "builtin:emerald_cinema",
    "builtin:warm_pastel",
    "builtin:noir_contrast",
    "builtin:silver_gelatin",
    "builtin:sepia_archive",
    "builtin:infrared_aero",
    "builtin:sunset_vapor",
    "builtin:moody_emerald",
    "builtin:filmic_warm_matte",
];

/// Consolidated 5-tool MCP specification (~900 tokens total instead of ~4,500+ across 28 tools)
/// giving 100% parity with all 38 human editing commands.
pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "inspect",
            "description": "Read project state, clip details, creative IDs, history, visual frame JPEG, or FFmpeg audio/scene analysis.",
            "inputSchema": {
                "type": "object",
                "required": ["what"],
                "properties": {
                    "what": {
                        "type": "string",
                        "enum": ["summary", "clip", "catalog", "log", "frame", "storyboard", "silences", "scenes", "beats"]
                    },
                    "clip_id": { "type": "string" },
                    "asset_id": { "type": "string" },
                    "category": { "type": "string", "enum": ["all", "effects", "transitions", "filters", "masks", "sfx", "templates"] },
                    "time_sec": { "type": "number" },
                    "max_width": { "type": "integer", "description": "Default 512" },
                    "cols": { "type": "integer", "description": "Storyboard grid cols (default 3)" },
                    "rows": { "type": "integer", "description": "Storyboard grid rows (default 3)" },
                    "limit": { "type": "integer" },
                    "noise_db": { "type": "number" },
                    "min_duration_sec": { "type": "number" },
                    "threshold": { "type": "number" },
                    "min_interval_sec": { "type": "number" },
                    "sensitivity": { "type": "number" }
                }
            }
        },
        {
            "name": "timeline",
            "description": "Execute one or many structural timeline ops in 1 undoable batch: add_media, add_text, add_effect, add_adjustment, add_sfx, auto_duck, move, trim, split, delete, duplicate, remove_silences, add_track, track_state, set_playhead, set_zoom, select_clip, project_settings, undo, redo, undo_ai.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "label": { "type": "string" },
                    "ops": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["op"],
                            "properties": {
                                "op": { "type": "string" },
                                "clip_id": { "type": "string" },
                                "speech_clip_id": { "type": "string" },
                                "asset_id": { "type": "string" },
                                "sfx_id": { "type": "string" },
                                "track_id": { "type": "string" },
                                "kind": { "type": "string" },
                                "name": { "type": "string" },
                                "content": { "type": "string" },
                                "subtitle": { "type": "string" },
                                "template_id": { "type": "string" },
                                "effect_id": { "type": "string" },
                                "start_sec": { "type": "number" },
                                "duration_sec": { "type": "number" },
                                "source_start_sec": { "type": "number" },
                                "at_sec": { "type": "number" },
                                "edge": { "type": "string" },
                                "delta_sec": { "type": "number" },
                                "sec": { "type": "number" },
                                "px_per_sec": { "type": "number" },
                                "intensity": { "type": "number" },
                                "volume": { "type": "number" },
                                "duck_gain": { "type": "number" },
                                "font_size": { "type": "number" },
                                "color": { "type": "string" },
                                "bg_color": { "type": "string" },
                                "animation": { "type": "string" },
                                "muted": { "type": "boolean" },
                                "locked": { "type": "boolean" },
                                "width": { "type": "integer" },
                                "height": { "type": "integer" },
                                "fps": { "type": "number" },
                                "background_color": { "type": "string" },
                                "noise_db": { "type": "number" },
                                "min_duration_sec": { "type": "number" },
                                "pad_sec": { "type": "number" }
                            }
                        }
                    }
                }
            }
        },
        {
            "name": "style",
            "description": "Style clips (including adjustment layers) with sparse patches: transform (x/y normalized -1..1, scale, motion_blur 0..1), color (18 tone sliders, lift/gamma/gain [r,g,b] -0.5..0.5, luma_curve [y0..y4] 0..1), hsl (-1..1), filter, audio (volume, fades, eq_low_db/eq_mid_db/eq_high_db), speed + keep_duration, speed_ramp [{time_norm,speed}], transition, chroma_key, crop_mask, text (subtitle, template_id, accent_color, letter_spacing), effect, or keyframe.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "transform": { "type": "object" },
                    "color": { "type": "object" },
                    "hsl": { "type": "object", "description": "8-ch HSL (-1..1): {red|orange|yellow|green|aqua|blue|purple|magenta:{hue?,sat?,lum?}}" },
                    "filter": { "type": "object", "description": "{id, intensity?}" },
                    "audio": { "type": "object", "description": "{volume?, fade_in_sec?, fade_out_sec?, eq_low_db?, eq_mid_db?, eq_high_db?}" },
                    "speed": { "type": "number" },
                    "keep_duration": { "type": "boolean" },
                    "speed_ramp": { "type": "array", "items": { "type": "object" } },
                    "reversed": { "type": "boolean" },
                    "transition": { "type": "object", "description": "{transition_id, duration_sec?} or null" },
                    "chroma_key": { "type": "object" },
                    "crop_mask": { "type": "object" },
                    "text": { "type": "object" },
                    "effect": { "type": "object" },
                    "keyframe": { "type": "object", "description": "{action:upsert|remove, time_sec, x?, y?, scale?, rotation_deg?, opacity?, easing?}" },
                    "edits": { "type": "array", "items": { "type": "object" } }
                }
            }
        },
        {
            "name": "mask",
            "description": "Create or edit Lightroom-style selective adjustment masks on a clip (radial_gradient, linear_gradient, luminance_range, color_range; coordinates 0..1 top-left origin) with 13 local Light/Color/Presence sliders.",
            "inputSchema": {
                "type": "object",
                "required": ["action", "clip_id"],
                "properties": {
                    "action": { "type": "string", "enum": ["add", "update", "remove"] },
                    "clip_id": { "type": "string" },
                    "mask_id": { "type": "string" },
                    "kind": { "type": "string", "enum": ["radial_gradient", "linear_gradient", "luminance_range", "color_range"] },
                    "name": { "type": "string" },
                    "enabled": { "type": "boolean" },
                    "invert": { "type": "boolean" },
                    "amount": { "type": "number" },
                    "geometry": { "type": "object" },
                    "adjustments": { "type": "object" }
                }
            }
        },
        {
            "name": "media_project",
            "description": "Import local video/image/audio files, remove assets, create/rename/save/load .cadence projects, or render final GPU MP4 export.",
            "inputSchema": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["import", "remove_asset", "save", "load", "new_project", "rename", "export"] },
                    "path": { "type": "string" },
                    "add_to_timeline": { "type": "boolean" },
                    "track_id": { "type": "string" },
                    "asset_id": { "type": "string" },
                    "name": { "type": "string" },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" },
                    "fps": { "type": "number" },
                    "crf": { "type": "integer" }
                }
            }
        }
    ])
}

fn tool_text_ok(payload: Value) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": serde_json::to_string(&payload).unwrap_or_default()
            }
        ],
        "isError": false
    })
}

fn tool_text_err(msg: impl Into<String>) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": msg.into()
            }
        ],
        "isError": true
    })
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn near_zero(v: f64) -> bool {
    v.abs() < 1e-4
}

fn suggest_id(candidate: &str, valid: &[&str]) -> String {
    let q = candidate.trim().to_ascii_lowercase();
    let mut scored: Vec<(usize, &str)> = valid
        .iter()
        .map(|&id| {
            let low = id.to_ascii_lowercase();
            let score = if low == q {
                0
            } else if low.contains(&q) || q.contains(&low) {
                1
            } else {
                let q_parts: Vec<&str> = q.split(['_', ':', '-']).collect();
                let hits = q_parts
                    .iter()
                    .filter(|p| !p.is_empty() && low.contains(*p))
                    .count();
                100usize.saturating_sub(hits * 25)
            };
            (score, id)
        })
        .collect();
    scored.sort_by_key(|(s, _)| *s);
    let top: Vec<&str> = scored.into_iter().take(5).map(|(_, id)| id).collect();
    format!("Valid examples: {}", top.join(", "))
}

fn sparse_color(c: &ColorGrade) -> Option<Value> {
    let mut m = Map::new();
    let pairs = [
        ("exposure", c.exposure),
        ("brightness", c.brightness),
        ("contrast", c.contrast),
        ("highlights", c.highlights),
        ("shadows", c.shadows),
        ("whites", c.whites),
        ("blacks", c.blacks),
        ("temperature", c.temperature),
        ("tint", c.tint),
        ("vibrance", c.vibrance),
        ("saturation", c.saturation),
        ("clarity", c.clarity),
        ("dehaze", c.dehaze),
        ("vignette", c.vignette),
        ("sharpen", c.sharpen),
        ("fade", c.fade),
    ];
    for (k, v) in pairs {
        if !near_zero(v) {
            m.insert(k.into(), json!(round3(v)));
        }
    }
    if let Some(ref lut) = c.lut_path {
        m.insert("lut".into(), json!(lut));
        if (c.lut_intensity - 1.0).abs() > 1e-3 {
            m.insert("lut_intensity".into(), json!(round3(c.lut_intensity)));
        }
    }
    let mut hsl_map = Map::new();
    let hsl_chs = [
        ("red", &c.hsl.red),
        ("orange", &c.hsl.orange),
        ("yellow", &c.hsl.yellow),
        ("green", &c.hsl.green),
        ("aqua", &c.hsl.aqua),
        ("blue", &c.hsl.blue),
        ("purple", &c.hsl.purple),
        ("magenta", &c.hsl.magenta),
    ];
    for (name, ch) in hsl_chs {
        if !near_zero(ch.hue) || !near_zero(ch.sat) || !near_zero(ch.lum) {
            hsl_map.insert(
                name.into(),
                json!({ "h": round3(ch.hue), "s": round3(ch.sat), "l": round3(ch.lum) }),
            );
        }
    }
    if !hsl_map.is_empty() {
        m.insert("hsl".into(), Value::Object(hsl_map));
    }
    if c.lift.iter().any(|v| !near_zero(*v)) {
        m.insert(
            "lift".into(),
            json!([round3(c.lift[0]), round3(c.lift[1]), round3(c.lift[2])]),
        );
    }
    if c.gamma.iter().any(|v| !near_zero(*v)) {
        m.insert(
            "gamma".into(),
            json!([round3(c.gamma[0]), round3(c.gamma[1]), round3(c.gamma[2])]),
        );
    }
    if c.gain.iter().any(|v| !near_zero(*v)) {
        m.insert(
            "gain".into(),
            json!([round3(c.gain[0]), round3(c.gain[1]), round3(c.gain[2])]),
        );
    }
    let def_c = default_luma_curve();
    if (0..5).any(|i| (c.luma_curve[i] - def_c[i]).abs() > 1e-3) {
        m.insert(
            "luma_curve".into(),
            json!(c.luma_curve.iter().map(|v| round3(*v)).collect::<Vec<f64>>()),
        );
    }
    if m.is_empty() {
        None
    } else {
        Some(Value::Object(m))
    }
}

fn sparse_transform(t: &acut_core::Transform) -> Option<Value> {
    let mut m = Map::new();
    if !near_zero(t.x) { m.insert("x".into(), json!(round3(t.x))); }
    if !near_zero(t.y) { m.insert("y".into(), json!(round3(t.y))); }
    if (t.scale - 1.0).abs() > 1e-4 { m.insert("scale".into(), json!(round3(t.scale))); }
    if !near_zero(t.rotation_deg) { m.insert("rot".into(), json!(round3(t.rotation_deg))); }
    if t.flip_h { m.insert("flip_h".into(), json!(true)); }
    if t.flip_v { m.insert("flip_v".into(), json!(true)); }
    if (t.opacity - 1.0).abs() > 1e-4 { m.insert("opacity".into(), json!(round3(t.opacity))); }
    if t.blend_mode != "normal" { m.insert("blend".into(), json!(t.blend_mode)); }
    if !near_zero(t.motion_blur) { m.insert("motion_blur".into(), json!(round3(t.motion_blur))); }
    if m.is_empty() { None } else { Some(Value::Object(m)) }
}

fn serialize_sparse_clip(c: &acut_core::Clip) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), json!(c.id));
    m.insert("track".into(), json!(c.track_id));
    m.insert("name".into(), json!(c.name));
    m.insert("start".into(), json!(round3(c.start_sec)));
    m.insert("dur".into(), json!(round3(c.duration_sec)));

    match &c.kind {
        ClipKind::Media {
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
        } => {
            m.insert("type".into(), json!("media"));
            m.insert("asset".into(), json!(asset_id));
            if *source_start_sec > 1e-3 {
                m.insert("src_start".into(), json!(round3(*source_start_sec)));
            }
            if (*speed - 1.0).abs() > 1e-3 {
                m.insert("speed".into(), json!(round3(*speed)));
            }
            if !speed_points.is_empty() {
                m.insert("speed_ramp".into(), json!(speed_points.len()));
            }
            if *reversed {
                m.insert("reversed".into(), json!(true));
            }
            if (*volume - 1.0).abs() > 1e-3
                || *fade_in_sec > 1e-3
                || *fade_out_sec > 1e-3
                || !near_zero(*eq_low_db)
                || !near_zero(*eq_mid_db)
                || !near_zero(*eq_high_db)
                || !duck_regions.is_empty()
            {
                let mut am = Map::new();
                am.insert("vol".into(), json!(round3(*volume)));
                if *fade_in_sec > 1e-3 { am.insert("fade_in".into(), json!(round3(*fade_in_sec))); }
                if *fade_out_sec > 1e-3 { am.insert("fade_out".into(), json!(round3(*fade_out_sec))); }
                if !near_zero(*eq_low_db) || !near_zero(*eq_mid_db) || !near_zero(*eq_high_db) {
                    am.insert(
                        "eq".into(),
                        json!([round3(*eq_low_db), round3(*eq_mid_db), round3(*eq_high_db)]),
                    );
                }
                if !duck_regions.is_empty() {
                    am.insert("ducked_spans".into(), json!(duck_regions.len()));
                }
                m.insert("audio".into(), Value::Object(am));
            }
        }
        ClipKind::Text {
            content,
            subtitle,
            template_id,
            animation,
            font_size,
            ..
        } => {
            m.insert("type".into(), json!("text"));
            m.insert("text".into(), json!(content));
            if let Some(ref sub) = subtitle {
                if !sub.is_empty() {
                    m.insert("subtitle".into(), json!(sub));
                }
            }
            if let Some(ref tmpl) = template_id {
                if !tmpl.is_empty() && tmpl != "none" {
                    m.insert("template".into(), json!(tmpl));
                }
            }
            m.insert("font_size".into(), json!(round3(*font_size)));
            if animation != "none" {
                m.insert("anim".into(), json!(animation));
            }
        }
        ClipKind::Effect {
            effect_id,
            intensity,
            ..
        } => {
            m.insert("type".into(), json!("effect"));
            m.insert("effect_id".into(), json!(effect_id));
            m.insert("intensity".into(), json!(round3(*intensity)));
        }
        ClipKind::Adjustment {} => {
            m.insert("type".into(), json!("adjustment"));
        }
    }

    if let Some(tr) = sparse_transform(&c.transform) {
        m.insert("tr".into(), tr);
    }
    if let Some(col) = sparse_color(&c.color) {
        m.insert("color".into(), col);
    }
    if c.chroma_key.enabled {
        m.insert("chroma_key".into(), json!(c.chroma_key));
    }
    if c.mask.shape != "none" {
        m.insert("crop_mask".into(), json!(c.mask));
    }
    if !c.adjustment_masks.is_empty() {
        let brief: Vec<Value> = c
            .adjustment_masks
            .iter()
            .map(|am| {
                let kind = match &am.geometry {
                    MaskGeometry::RadialGradient { .. } => "radial",
                    MaskGeometry::LinearGradient { .. } => "linear",
                    MaskGeometry::LuminanceRange { .. } => "luma",
                    MaskGeometry::ColorRange { .. } => "color",
                };
                json!({
                    "id": am.id,
                    "name": am.name,
                    "kind": kind,
                    "on": am.enabled,
                    "inv": am.invert,
                    "amt": round3(am.amount)
                })
            })
            .collect();
        m.insert("masks".into(), Value::Array(brief));
    }
    if let Some(ref trans) = c.transition_out {
        m.insert(
            "trans".into(),
            json!({ "id": trans.transition_id, "dur": round3(trans.duration_sec) }),
        );
    }
    if !c.keyframes.is_empty() {
        m.insert("keyframes".into(), json!(c.keyframes.len()));
    }
    Value::Object(m)
}

fn serialize_sparse_summary(env: &StateEnvelope) -> Value {
    let st = &env.state;
    let tracks: Vec<Value> = st
        .tracks
        .iter()
        .map(|t| {
            let mut tm = Map::new();
            tm.insert("id".into(), json!(t.id));
            tm.insert("name".into(), json!(t.name));
            tm.insert("kind".into(), json!(t.kind));
            if t.muted { tm.insert("muted".into(), json!(true)); }
            if t.locked { tm.insert("locked".into(), json!(true)); }
            if !t.visible { tm.insert("visible".into(), json!(false)); }
            Value::Object(tm)
        })
        .collect();

    let assets: Vec<Value> = st
        .assets
        .iter()
        .map(|a| {
            json!({
                "id": a.id,
                "name": a.name,
                "kind": a.kind,
                "dur": round3(a.duration_sec),
                "w": a.width,
                "h": a.height
            })
        })
        .collect();

    let clips: Vec<Value> = st.clips.iter().map(serialize_sparse_clip).collect();

    let mut out = Map::new();
    out.insert("name".into(), json!(st.name));
    out.insert("w".into(), json!(st.settings.width));
    out.insert("h".into(), json!(st.settings.height));
    out.insert("fps".into(), json!(st.settings.fps));
    out.insert("playhead".into(), json!(round3(st.playhead_sec)));
    out.insert("dur".into(), json!(round3(st.total_duration_sec())));
    if let Some(ref sel) = st.selected_clip_id {
        out.insert("sel".into(), json!(sel));
    }
    out.insert("tracks".into(), Value::Array(tracks));
    out.insert("assets".into(), Value::Array(assets));
    out.insert("clips".into(), Value::Array(clips));
    out.insert("undo".into(), json!(env.can_undo));
    out.insert("redo".into(), json!(env.can_redo));
    out.insert("undo_ai".into(), json!(env.can_undo_ai));
    let warnings = compute_timeline_warnings(st);
    if !warnings.is_empty() {
        out.insert("warnings".into(), json!(warnings));
    }
    Value::Object(out)
}

fn compute_timeline_warnings(st: &ProjectState) -> Vec<String> {
    let mut warnings = Vec::new();
    for tr in &st.tracks {
        if tr.kind != TrackKind::Video {
            continue;
        }
        let mut clips: Vec<&acut_core::Clip> = st
            .clips
            .iter()
            .filter(|c| c.track_id == tr.id)
            .collect();
        clips.sort_by(|a, b| a.start_sec.total_cmp(&b.start_sec));
        for pair in clips.windows(2) {
            let a = pair[0];
            let b = pair[1];
            let a_end = a.start_sec + a.duration_sec;
            let gap = b.start_sec - a_end;
            if gap > 0.05 {
                warnings.push(format!(
                    "black gap ({:.2}s) on {} between '{}' and '{}'",
                    gap, tr.id, a.id, b.id
                ));
            } else if gap < -0.05 {
                warnings.push(format!(
                    "overlap ({:.2}s) on {} between '{}' and '{}'",
                    -gap, tr.id, a.id, b.id
                ));
            }
            if a.transition_out.is_some() && gap > 0.08 {
                warnings.push(format!(
                    "transition on '{}' has no adjacent next clip (gap {:.2}s)",
                    a.id, gap
                ));
            }
        }
    }
    for c in &st.clips {
        if c.keyframes.len() == 1 {
            warnings.push(format!(
                "clip '{}' has only 1 keyframe (add both start and end keyframes to animate)",
                c.id
            ));
        }
    }
    warnings
}

fn compact_receipt(res: &DispatchResult) -> Value {
    let mut m = Map::new();
    m.insert("ok".into(), json!(true));
    m.insert("rev".into(), json!(res.revision));
    m.insert("dur".into(), json!(round3(res.state.total_duration_sec())));
    if let Some(ref cid) = res.created_id {
        m.insert("created".into(), json!(cid));
    }
    if !res.summary.is_empty() {
        m.insert("msg".into(), json!(res.summary));
    }
    let warnings = compute_timeline_warnings(&res.state);
    if !warnings.is_empty() {
        m.insert("warnings".into(), json!(warnings));
    }
    Value::Object(m)
}

pub async fn handle_mcp_request(runtime: &AppRuntime, req: JsonRpcRequest) -> Option<JsonRpcResponse> {
    if req.method.starts_with("notifications/") {
        return None;
    }

    let id = req.id.clone();
    match req.method.as_str() {
        "initialize" => Some(JsonRpcResponse::ok(
            id,
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "cadence",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )),
        "ping" => Some(JsonRpcResponse::ok(id, json!({}))),
        "tools/list" => Some(JsonRpcResponse::ok(
            id,
            json!({ "tools": mcp_tool_definitions() }),
        )),
        "tools/call" => {
            let params = req.params.unwrap_or_else(|| json!({}));
            let tool_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = execute_mcp_tool(runtime, tool_name, args).await;
            Some(JsonRpcResponse::ok(id, result))
        }
        other => Some(JsonRpcResponse::err(
            id,
            -32601,
            format!("method not found: {}", other),
        )),
    }
}

pub async fn execute_mcp_tool(runtime: &AppRuntime, tool_name: &str, args: Value) -> Value {
    let ai_actor = Actor::Ai {
        client: Some("mcp".to_string()),
    };
    execute_mcp_tool_as(runtime, ai_actor, tool_name, args).await
}

pub async fn execute_mcp_tool_as(
    runtime: &AppRuntime,
    ai_actor: Actor,
    tool_name: &str,
    args: Value,
) -> Value {
    match tool_name {
        // ============================================================
        // 5 CONSOLIDATED HIGH-POWER TOOLS
        // ============================================================
        "inspect" => handle_inspect(runtime, &args).await,
        "timeline" => handle_timeline(runtime, ai_actor, &args).await,
        "style" => handle_style(runtime, ai_actor, &args),
        "mask" => handle_mask(runtime, ai_actor, &args),
        "media_project" => handle_media_project(runtime, ai_actor, &args).await,

        // ============================================================
        // HIDDEN BACKWARD-COMPATIBLE ALIASES
        // ============================================================
        "get_project_state" => tool_text_ok(serialize_sparse_summary(&runtime.snapshot())),
        "get_action_log" => handle_inspect(
            runtime,
            &json!({ "what": "log", "limit": args.get("limit").cloned().unwrap_or(json!(25)) }),
        )
        .await,
        "import_media" => handle_media_project(
            runtime,
            ai_actor,
            &json!({
                "action": "import",
                "path": args.get("path"),
                "add_to_timeline": args.get("add_to_timeline"),
                "track_id": args.get("track_id")
            }),
        )
        .await,
        "dispatch_command" => {
            let Some(payload) = args.get("payload").cloned() else {
                return tool_text_err("missing required field: payload");
            };
            let cmd: Command = match serde_json::from_value(payload) {
                Ok(c) => c,
                Err(e) => return tool_text_err(format!("invalid command payload: {}", e)),
            };
            match runtime.dispatch(ai_actor, cmd) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "dispatch_batch" => {
            let label = args
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("AI batch edit")
                .to_string();
            let Some(raw_cmds) = args.get("commands").cloned() else {
                return tool_text_err("missing required field: commands");
            };
            let cmds: Vec<Command> = match serde_json::from_value(raw_cmds) {
                Ok(c) => c,
                Err(e) => return tool_text_err(format!("invalid commands array: {}", e)),
            };
            match runtime.dispatch(ai_actor, Command::Batch { label, commands: cmds }) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "split_clip" => dispatch_single_timeline_op(runtime, ai_actor, "split", &args).await,
        "trim_clip" => dispatch_single_timeline_op(runtime, ai_actor, "trim", &args).await,
        "move_clip" => dispatch_single_timeline_op(runtime, ai_actor, "move", &args).await,
        "delete_clip" => dispatch_single_timeline_op(runtime, ai_actor, "delete", &args).await,
        "remove_asset" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str()).unwrap_or("");
            handle_media_project(
                runtime,
                ai_actor,
                &json!({ "action": "remove_asset", "asset_id": asset_id }),
            )
            .await
        }
        "add_text_clip" => dispatch_single_timeline_op(runtime, ai_actor, "add_text", &args).await,
        "add_effect_clip" => {
            dispatch_single_timeline_op(runtime, ai_actor, "add_effect", &args).await
        }
        "set_clip_transition" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let transition = match args.get("transition_id").and_then(|v| v.as_str()) {
                Some(tid) if !tid.is_empty() && tid != "none" => {
                    json!({ "transition_id": tid, "duration_sec": args.get("duration_sec").cloned().unwrap_or(json!(0.8)) })
                }
                _ => Value::Null,
            };
            handle_style(
                runtime,
                ai_actor,
                &json!({ "clip_id": clip_id, "transition": transition }),
            )
        }
        "set_clip_color" => handle_style(
            runtime,
            ai_actor,
            &json!({ "clip_id": args.get("clip_id"), "color": args }),
        ),
        "apply_filter_preset" => handle_style(
            runtime,
            ai_actor,
            &json!({
                "clip_id": args.get("clip_id"),
                "filter": {
                    "id": args.get("filter_id"),
                    "intensity": args.get("intensity").cloned().unwrap_or(json!(0.85))
                }
            }),
        ),
        "list_creative_catalog" => handle_inspect(
            runtime,
            &json!({ "what": "catalog", "category": "all" }),
        )
        .await,
        "add_adjustment_mask" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("action".into(), json!("add"));
            }
            handle_mask(runtime, ai_actor, &next)
        }
        "update_adjustment_mask" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("action".into(), json!("update"));
            }
            handle_mask(runtime, ai_actor, &next)
        }
        "remove_adjustment_mask" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("action".into(), json!("remove"));
            }
            handle_mask(runtime, ai_actor, &next)
        }
        "set_playhead" => {
            dispatch_single_timeline_op(runtime, ai_actor, "set_playhead", &args).await
        }
        "undo_last_ai_action" => {
            dispatch_single_timeline_op(runtime, ai_actor, "undo_ai", &args).await
        }
        "inspect_frame" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("what".into(), json!("frame"));
            }
            handle_inspect(runtime, &next).await
        }
        "detect_silences" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("what".into(), json!("silences"));
            }
            handle_inspect(runtime, &next).await
        }
        "remove_silences" => {
            dispatch_single_timeline_op(runtime, ai_actor, "remove_silences", &args).await
        }
        "detect_scenes" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("what".into(), json!("scenes"));
            }
            handle_inspect(runtime, &next).await
        }
        "detect_beats" => {
            let mut next = args.clone();
            if let Some(o) = next.as_object_mut() {
                o.insert("what".into(), json!("beats"));
            }
            handle_inspect(runtime, &next).await
        }
        "save_project" => handle_media_project(
            runtime,
            ai_actor,
            &json!({ "action": "save", "path": args.get("path") }),
        )
        .await,
        "load_project" => handle_media_project(
            runtime,
            ai_actor,
            &json!({ "action": "load", "path": args.get("path") }),
        )
        .await,
        other => tool_text_err(format!(
            "unknown tool '{}'. Available tools: inspect, timeline, style, mask, media_project",
            other
        )),
    }
}

async fn handle_inspect(runtime: &AppRuntime, args: &Value) -> Value {
    let what = args.get("what").and_then(|v| v.as_str()).unwrap_or("summary");
    match what {
        "summary" => tool_text_ok(serialize_sparse_summary(&runtime.snapshot())),
        "clip" => {
            let cid = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let env = runtime.snapshot();
            let Some(clip) = env.state.clip_by_id(cid) else {
                return tool_text_err(format!("clip '{}' not found", cid));
            };
            tool_text_ok(json!(clip))
        }
        "catalog" => {
            let cat = args
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("all");
            let mut m = Map::new();
            if cat == "all" || cat == "effects" {
                m.insert("effects".into(), json!(EFFECT_IDS));
            }
            if cat == "all" || cat == "transitions" {
                m.insert("transitions".into(), json!(TRANSITION_IDS));
            }
            if cat == "all" || cat == "filters" {
                m.insert("filters".into(), json!(FILTER_IDS));
            }
            if cat == "all" || cat == "masks" {
                m.insert(
                    "mask_kinds".into(),
                    json!(["radial_gradient", "linear_gradient", "luminance_range", "color_range"]),
                );
            }
            if cat == "all" || cat == "sfx" {
                m.insert("sfx".into(), json!(SFX_IDS));
            }
            if cat == "all" || cat == "templates" {
                m.insert(
                    "title_templates".into(),
                    json!([
                        "none",
                        "cinema_lower_third",
                        "editorial_split",
                        "minimal_chapter",
                        "glass_badge",
                        "accent_bracket"
                    ]),
                );
            }
            tool_text_ok(Value::Object(m))
        }
        "log" => {
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(20) as usize;
            let env = runtime.snapshot();
            let len = env.action_log.len();
            let slice = &env.action_log[len.saturating_sub(limit)..];
            tool_text_ok(json!({ "actions": slice }))
        }
        "frame" => {
            let time_sec = args.get("time_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let max_width = args.get("max_width").and_then(|v| v.as_u64()).unwrap_or(512) as u32;
            match runtime.inspect_frame(time_sec, max_width).await {
                Ok(frame) => {
                    let mut meta = json!({
                        "src": frame.source,
                        "t": round3(frame.time_sec),
                        "w": max_width
                    });
                    if let Some(sc) = frame.scopes {
                        meta["avg_luma"] = json!(round3(sc.avg_luma));
                        meta["hi_clip_pct"] = json!(round3(sc.hi_clip_pct));
                        meta["sh_crush_pct"] = json!(round3(sc.sh_crush_pct));
                    }
                    json!({
                        "content": [
                            {
                                "type": "image",
                                "data": frame.base64_jpeg,
                                "mimeType": frame.mime_type
                            },
                            {
                                "type": "text",
                                "text": serde_json::to_string(&meta).unwrap_or_default()
                            }
                        ],
                        "isError": false
                    })
                }
                Err(e) => tool_text_err(e),
            }
        }
        "storyboard" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str());
            let clip_id = args.get("clip_id").and_then(|v| v.as_str());
            let cols = args.get("cols").and_then(|v| v.as_u64()).unwrap_or(3) as u32;
            let rows = args.get("rows").and_then(|v| v.as_u64()).unwrap_or(3) as u32;
            match runtime.inspect_storyboard(asset_id, clip_id, cols, rows).await {
                Ok(sheet) => json!({
                    "content": [
                        {
                            "type": "image",
                            "data": sheet.base64_jpeg,
                            "mimeType": sheet.mime_type
                        },
                        {
                            "type": "text",
                            "text": serde_json::to_string(&json!({
                                "asset_id": sheet.asset_id,
                                "name": sheet.asset_name,
                                "dur": round3(sheet.duration_sec),
                                "grid": format!("{}x{}", sheet.cols, sheet.rows),
                                "timestamps": sheet.timestamps
                            })).unwrap_or_default()
                        }
                    ],
                    "isError": false
                }),
                Err(e) => tool_text_err(e),
            }
        }
        "silences" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str());
            let clip_id = args.get("clip_id").and_then(|v| v.as_str());
            let noise_db = args.get("noise_db").and_then(|v| v.as_f64()).unwrap_or(-35.0);
            let min_dur = args
                .get("min_duration_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.45);
            match runtime
                .analyze_silences(asset_id, clip_id, noise_db, min_dur)
                .await
            {
                Ok(res) => tool_text_ok(serde_json::to_value(res).unwrap_or_default()),
                Err(e) => tool_text_err(e),
            }
        }
        "scenes" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str());
            let clip_id = args.get("clip_id").and_then(|v| v.as_str());
            let threshold = args.get("threshold").and_then(|v| v.as_f64()).unwrap_or(0.32);
            match runtime.analyze_scenes(asset_id, clip_id, threshold).await {
                Ok(res) => tool_text_ok(serde_json::to_value(res).unwrap_or_default()),
                Err(e) => tool_text_err(e),
            }
        }
        "beats" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str());
            let clip_id = args.get("clip_id").and_then(|v| v.as_str());
            let min_gap = args
                .get("min_interval_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.24);
            let sens = args.get("sensitivity").and_then(|v| v.as_f64()).unwrap_or(0.65);
            match runtime.analyze_beats(asset_id, clip_id, min_gap, sens).await {
                Ok(res) => tool_text_ok(serde_json::to_value(res).unwrap_or_default()),
                Err(e) => tool_text_err(e),
            }
        }
        other => tool_text_err(format!(
            "unknown inspect target '{}'. Use: summary, clip, catalog, log, frame, silences, scenes, beats",
            other
        )),
    }
}

async fn dispatch_single_timeline_op(
    runtime: &AppRuntime,
    ai_actor: Actor,
    op_name: &str,
    args: &Value,
) -> Value {
    let mut op = args.clone();
    if let Some(m) = op.as_object_mut() {
        m.insert("op".into(), json!(op_name));
    }
    handle_timeline(runtime, ai_actor, &json!({ "ops": [op] })).await
}

fn parse_track_kind(s: &str) -> Result<TrackKind, String> {
    match s.trim().to_ascii_lowercase().as_str() {
        "video" => Ok(TrackKind::Video),
        "overlay" => Ok(TrackKind::Overlay),
        "text" => Ok(TrackKind::Text),
        "effect" => Ok(TrackKind::Effect),
        "audio" => Ok(TrackKind::Audio),
        other => Err(format!(
            "unknown track kind '{}'. Use: video, overlay, text, effect, audio",
            other
        )),
    }
}

async fn handle_timeline(runtime: &AppRuntime, ai_actor: Actor, args: &Value) -> Value {
    let ops: Vec<Value> = if let Some(arr) = args.get("ops").and_then(|v| v.as_array()) {
        arr.clone()
    } else if args.get("op").is_some() {
        vec![args.clone()]
    } else {
        return tool_text_err("timeline requires 'ops' array or 'op'");
    };

    if ops.is_empty() {
        return tool_text_err("timeline 'ops' cannot be empty");
    }

    if ops.len() == 1 {
        let first = &ops[0];
        let op_name = first.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op_name {
            "remove_silences" => {
                let clip_id = first.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                let noise_db = first.get("noise_db").and_then(|v| v.as_f64()).unwrap_or(-35.0);
                let min_dur = first
                    .get("min_duration_sec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.45);
                let pad_sec = first.get("pad_sec").and_then(|v| v.as_f64()).unwrap_or(0.06);
                return match runtime
                    .remove_silences_from_clip(ai_actor, clip_id, noise_db, min_dur, pad_sec)
                    .await
                {
                    Ok((analysis, res)) => {
                        let mut r = compact_receipt(&res);
                        r["removed_silences"] = json!(analysis.silences.len());
                        r["silence_sec"] = json!(round3(analysis.total_silence_sec));
                        tool_text_ok(r)
                    }
                    Err(e) => tool_text_err(e),
                };
            }
            "undo" => {
                return match runtime.dispatch(ai_actor, Command::Undo) {
                    Ok(res) => tool_text_ok(compact_receipt(&res)),
                    Err(e) => tool_text_err(e.to_string()),
                };
            }
            "redo" => {
                return match runtime.dispatch(ai_actor, Command::Redo) {
                    Ok(res) => tool_text_ok(compact_receipt(&res)),
                    Err(e) => tool_text_err(e.to_string()),
                };
            }
            "undo_ai" => {
                return match runtime.dispatch(ai_actor, Command::UndoLastAiAction) {
                    Ok(res) => tool_text_ok(compact_receipt(&res)),
                    Err(e) => tool_text_err(e.to_string()),
                };
            }
            "add_sfx" => {
                let sfx_id = first.get("sfx_id").and_then(|v| v.as_str()).unwrap_or("whoosh_fast");
                let start_sec = first.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let track_id = first.get("track_id").and_then(|v| v.as_str()).map(|s| s.to_string());
                let volume = first.get("volume").and_then(|v| v.as_f64());
                return match runtime
                    .add_builtin_sfx(ai_actor, sfx_id, start_sec, track_id, volume)
                    .await
                {
                    Ok((asset, res)) => {
                        let mut r = compact_receipt(&res);
                        r["sfx_asset_id"] = json!(asset.id);
                        tool_text_ok(r)
                    }
                    Err(e) => tool_text_err(e),
                };
            }
            "auto_duck" => {
                let music_clip_id = first.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                let speech_clip_id = first.get("speech_clip_id").and_then(|v| v.as_str());
                let duck_gain = first.get("duck_gain").and_then(|v| v.as_f64()).unwrap_or(0.25);
                let noise_db = first.get("noise_db").and_then(|v| v.as_f64()).unwrap_or(-35.0);
                return match runtime
                    .auto_duck_music(ai_actor, music_clip_id, speech_clip_id, duck_gain, noise_db)
                    .await
                {
                    Ok((count, res)) => {
                        let mut r = compact_receipt(&res);
                        r["duck_regions"] = json!(count);
                        tool_text_ok(r)
                    }
                    Err(e) => tool_text_err(e),
                };
            }
            _ => {}
        }
    }

    // Also allow multiple add_sfx ops inside a multi-op timeline batch by pre-registering SFX WAVs
    for item in &ops {
        if item.get("op").and_then(|v| v.as_str()) == Some("add_sfx") {
            let sfx_id = item.get("sfx_id").and_then(|v| v.as_str()).unwrap_or("whoosh_fast");
            let start_sec = item.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let track_id = item.get("track_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let volume = item.get("volume").and_then(|v| v.as_f64());
            if let Err(e) = runtime
                .add_builtin_sfx(ai_actor.clone(), sfx_id, start_sec, track_id, volume)
                .await
            {
                return tool_text_err(e);
            }
        }
    }

    let snap = runtime.snapshot().state;
    let mut cmds: Vec<Command> = Vec::with_capacity(ops.len());
    let mut created_ids_note: Vec<String> = Vec::new();
    let mut cursor_notes: Vec<String> = Vec::new();

    for (idx, item) in ops.iter().enumerate() {
        let op = item.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "add_media" => {
                let asset_id = item.get("asset_id").and_then(|v| v.as_str()).unwrap_or("");
                let asset = snap.asset_by_id(asset_id);
                let default_track = match asset.map(|a| a.kind) {
                    Some(acut_core::MediaKind::Audio) => "track_audio_1",
                    _ => "track_video_1",
                };
                let track_id = item
                    .get("track_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(default_track)
                    .to_string();
                let start_sec = item
                    .get("start_sec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or_else(|| {
                        snap.clips
                            .iter()
                            .filter(|c| c.track_id == track_id)
                            .map(|c| c.start_sec + c.duration_sec)
                            .fold(0.0_f64, f64::max)
                    });
                cmds.push(Command::AddMediaClip {
                    track_id,
                    asset_id: asset_id.to_string(),
                    start_sec,
                    duration_sec: item.get("duration_sec").and_then(|v| v.as_f64()),
                    source_start_sec: item.get("source_start_sec").and_then(|v| v.as_f64()),
                    name: item.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()),
                });
            }
            "add_sfx" => {
                // Already handled above via runtime.add_builtin_sfx
            }
            "add_text" => {
                let content = item.get("content").and_then(|v| v.as_str()).unwrap_or("Title");
                let start_sec = item.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let duration_sec = item.get("duration_sec").and_then(|v| v.as_f64()).unwrap_or(3.0);
                let track_id = item
                    .get("track_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("track_text_1")
                    .to_string();
                cmds.push(Command::AddTextClip {
                    track_id,
                    content: content.to_string(),
                    start_sec,
                    duration_sec,
                    subtitle: item
                        .get("subtitle")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    template_id: item
                        .get("template_id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    accent_color: item
                        .get("accent_color")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    letter_spacing: item.get("letter_spacing").and_then(|v| v.as_f64()),
                    font_size: item.get("font_size").and_then(|v| v.as_f64()),
                    color: item.get("color").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    bg_color: item
                        .get("bg_color")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    animation: item
                        .get("animation")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                });
            }
            "add_adjustment" => {
                let start_sec = item.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let default_dur = snap.total_duration_sec().max(5.0);
                let duration_sec = item
                    .get("duration_sec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(default_dur);
                let track_id = item
                    .get("track_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("track_effect_1")
                    .to_string();
                let name = item.get("name").and_then(|v| v.as_str()).map(|s| s.to_string());
                cmds.push(Command::AddAdjustmentClip {
                    track_id,
                    start_sec,
                    duration_sec,
                    name,
                });
            }
            "add_effect" => {
                let effect_id = item
                    .get("effect_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("rgb_glitch");
                if !EFFECT_IDS.contains(&effect_id) {
                    return tool_text_err(format!(
                        "unknown effect_id '{}'. {}",
                        effect_id,
                        suggest_id(effect_id, EFFECT_IDS)
                    ));
                }
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or(effect_id);
                let start_sec = item.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let duration_sec = item.get("duration_sec").and_then(|v| v.as_f64()).unwrap_or(3.0);
                let track_id = item
                    .get("track_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("track_effect_1")
                    .to_string();
                cmds.push(Command::AddEffectClip {
                    track_id,
                    effect_id: effect_id.to_string(),
                    name: name.to_string(),
                    start_sec,
                    duration_sec,
                    intensity: item.get("intensity").and_then(|v| v.as_f64()),
                    params: BTreeMap::new(),
                });
            }
            "move" => {
                let clip_id = item.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                let Some(start_sec) = item.get("start_sec").and_then(|v| v.as_f64()) else {
                    return tool_text_err(format!("op[{}] move missing start_sec", idx));
                };
                cmds.push(Command::MoveClip {
                    clip_id: clip_id.to_string(),
                    track_id: item
                        .get("track_id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    start_sec,
                });
            }
            "trim" => {
                let clip_id = item.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                let edge = item.get("edge").and_then(|v| v.as_str()).unwrap_or("end");
                let Some(delta_sec) = item.get("delta_sec").and_then(|v| v.as_f64()) else {
                    return tool_text_err(format!("op[{}] trim missing delta_sec", idx));
                };
                if edge == "start" {
                    cmds.push(Command::TrimClipStart {
                        clip_id: clip_id.to_string(),
                        delta_sec,
                    });
                } else {
                    cmds.push(Command::TrimClipEnd {
                        clip_id: clip_id.to_string(),
                        delta_sec,
                    });
                }
            }
            "split" => {
                let clip_id = item.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                let Some(at_sec) = item.get("at_sec").and_then(|v| v.as_f64()) else {
                    return tool_text_err(format!("op[{}] split missing at_sec", idx));
                };
                cmds.push(Command::SplitClip {
                    clip_id: clip_id.to_string(),
                    at_sec,
                });
            }
            "delete" => {
                let clip_id = item.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                cmds.push(Command::DeleteClip {
                    clip_id: clip_id.to_string(),
                });
            }
            "duplicate" => {
                let clip_id = item.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
                cmds.push(Command::DuplicateClip {
                    clip_id: clip_id.to_string(),
                });
            }
            "add_track" => {
                let kind_str = item.get("kind").and_then(|v| v.as_str()).unwrap_or("overlay");
                let kind = match parse_track_kind(kind_str) {
                    Ok(k) => k,
                    Err(e) => return tool_text_err(e),
                };
                let name = item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("New Track")
                    .to_string();
                cmds.push(Command::AddTrack { name, kind });
            }
            "track_state" => {
                let track_id = item.get("track_id").and_then(|v| v.as_str()).unwrap_or("");
                let Some(tr) = snap.tracks.iter().find(|t| t.id == track_id) else {
                    return tool_text_err(format!("track '{}' not found", track_id));
                };
                if let Some(m) = item.get("muted").and_then(|v| v.as_bool()) {
                    if m != tr.muted {
                        cmds.push(Command::ToggleTrackMute {
                            track_id: track_id.to_string(),
                        });
                    }
                }
                if let Some(l) = item.get("locked").and_then(|v| v.as_bool()) {
                    if l != tr.locked {
                        cmds.push(Command::ToggleTrackLock {
                            track_id: track_id.to_string(),
                        });
                    }
                }
            }
            "set_playhead" => {
                let sec = item.get("sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
                cmds.push(Command::SetPlayhead { sec });
            }
            "set_zoom" => {
                let px_per_sec = item
                    .get("px_per_sec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(60.0);
                cmds.push(Command::SetZoom { px_per_sec });
            }
            "select_clip" => {
                let cid = item
                    .get("clip_id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                cmds.push(Command::SelectClip { clip_id: cid });
            }
            "project_settings" => {
                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                    cmds.push(Command::RenameProject {
                        name: name.to_string(),
                    });
                }
                let width = item.get("width").and_then(|v| v.as_u64()).map(|n| n as u32);
                let height = item.get("height").and_then(|v| v.as_u64()).map(|n| n as u32);
                let fps = item.get("fps").and_then(|v| v.as_f64());
                let bg = item
                    .get("background_color")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                if width.is_some() || height.is_some() || fps.is_some() || bg.is_some() {
                    cmds.push(Command::SetProjectSettings {
                        width,
                        height,
                        fps,
                        background_color: bg,
                    });
                }
            }
            other => {
                return tool_text_err(format!(
                    "op[{}] unknown timeline op '{}'. Valid ops: add_media, add_text, add_effect, move, trim, split, delete, duplicate, remove_silences, add_track, track_state, set_playhead, set_zoom, select_clip, project_settings, undo, redo, undo_ai",
                    idx, other
                ));
            }
        }
        cursor_notes.push(op.to_string());
    }

    if cmds.is_empty() {
        return tool_text_ok(json!({ "ok": true, "msg": "no-op" }));
    }

    let prev_clip_ids: Vec<String> = snap.clips.iter().map(|c| c.id.clone()).collect();
    let label = args
        .get("label")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Timeline: {}", cursor_notes.join(", ")));

    let cmd = if cmds.len() == 1 {
        cmds.into_iter().next().unwrap()
    } else {
        Command::Batch {
            label,
            commands: cmds,
        }
    };

    match runtime.dispatch(ai_actor, cmd) {
        Ok(res) => {
            for c in &res.state.clips {
                if !prev_clip_ids.contains(&c.id) {
                    created_ids_note.push(c.id.clone());
                }
            }
            let mut r = compact_receipt(&res);
            if created_ids_note.len() > 1 {
                r["created_clips"] = json!(created_ids_note);
            }
            tool_text_ok(r)
        }
        Err(e) => tool_text_err(e.to_string()),
    }
}

fn build_style_commands_for_clip(
    snap: &ProjectState,
    item: &Value,
    cmds: &mut Vec<Command>,
    style_notes: &mut Vec<String>,
) -> Result<(), String> {
    let clip_id = item
        .get("clip_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "style edit missing clip_id".to_string())?;
    let clip = snap
        .clip_by_id(clip_id)
        .ok_or_else(|| format!("clip '{}' not found", clip_id))?;

    if let Some(tr_obj) = item.get("transform").and_then(|v| v.as_object()) {
        let mut tr = clip.transform.clone();
        if let Some(v) = tr_obj.get("x").and_then(|v| v.as_f64()) {
            if v.abs() > 2.0 {
                style_notes.push(format!(
                    "clip '{}' transform.x={:.1} exceeds normalized -1..1 viewport range (0=center, -0.5=left, +0.5=right)",
                    clip_id, v
                ));
            }
            tr.x = v;
        }
        if let Some(v) = tr_obj.get("y").and_then(|v| v.as_f64()) {
            if v.abs() > 2.0 {
                style_notes.push(format!(
                    "clip '{}' transform.y={:.1} exceeds normalized -1..1 viewport range (0=center, -0.35=upper third, +0.35=lower third)",
                    clip_id, v
                ));
            }
            tr.y = v;
        }
        if let Some(v) = tr_obj.get("scale").and_then(|v| v.as_f64()) { tr.scale = v; }
        if let Some(v) = tr_obj.get("rotation_deg").and_then(|v| v.as_f64()) { tr.rotation_deg = v; }
        if let Some(v) = tr_obj.get("flip_h").and_then(|v| v.as_bool()) { tr.flip_h = v; }
        if let Some(v) = tr_obj.get("flip_v").and_then(|v| v.as_bool()) { tr.flip_v = v; }
        if let Some(v) = tr_obj.get("opacity").and_then(|v| v.as_f64()) { tr.opacity = v; }
        if let Some(v) = tr_obj.get("motion_blur").and_then(|v| v.as_f64()) {
            tr.motion_blur = v.clamp(0.0, 1.0);
        }
        if let Some(v) = tr_obj.get("blend_mode").and_then(|v| v.as_str()) {
            tr.blend_mode = v.to_string();
        }
        cmds.push(Command::SetClipTransform {
            clip_id: clip_id.to_string(),
            transform: tr,
        });
    }

    if item.get("color").is_some() || item.get("filter").is_some() || item.get("hsl").is_some() {
        let mut col = clip.color.clone();
        let mut auto_scaled_hsl = false;
        let norm_hsl_val = |raw: f64, scaled: &mut bool| -> f64 {
            if raw.abs() > 1.0 && raw.abs() <= 100.0 {
                *scaled = true;
                (raw / 100.0).clamp(-1.0, 1.0)
            } else {
                raw.clamp(-1.0, 1.0)
            }
        };
        let mut merge_hsl_obj = |hsl: &mut acut_core::HslMixer, ho: &Map<String, Value>| {
            let mut patch_ch = |ch: &mut acut_core::HslAdjust, key: &str| {
                if let Some(o) = ho.get(key).and_then(|v| v.as_object()) {
                    if let Some(v) = o.get("hue").or_else(|| o.get("h")).and_then(|v| v.as_f64()) {
                        ch.hue = norm_hsl_val(v, &mut auto_scaled_hsl);
                    }
                    if let Some(v) = o.get("sat").or_else(|| o.get("s")).and_then(|v| v.as_f64()) {
                        ch.sat = norm_hsl_val(v, &mut auto_scaled_hsl);
                    }
                    if let Some(v) = o.get("lum").or_else(|| o.get("l")).and_then(|v| v.as_f64()) {
                        ch.lum = norm_hsl_val(v, &mut auto_scaled_hsl);
                    }
                }
            };
            patch_ch(&mut hsl.red, "red");
            patch_ch(&mut hsl.orange, "orange");
            patch_ch(&mut hsl.yellow, "yellow");
            patch_ch(&mut hsl.green, "green");
            patch_ch(&mut hsl.aqua, "aqua");
            patch_ch(&mut hsl.blue, "blue");
            patch_ch(&mut hsl.purple, "purple");
            patch_ch(&mut hsl.magenta, "magenta");
        };
        if let Some(ho) = item.get("hsl").and_then(|v| v.as_object()) {
            merge_hsl_obj(&mut col.hsl, ho);
        }
        if let Some(co) = item.get("color").and_then(|v| v.as_object()) {
            if let Some(ho) = co.get("hsl").and_then(|v| v.as_object()) {
                merge_hsl_obj(&mut col.hsl, ho);
            }
            let parse_rgb3 = |val: Option<&Value>, cur: &mut [f64; 3]| {
                if let Some(arr) = val.and_then(|v| v.as_array()) {
                    for i in 0..3.min(arr.len()) {
                        if let Some(f) = arr[i].as_f64() {
                            cur[i] = f.clamp(-0.5, 0.5);
                        }
                    }
                }
            };
            parse_rgb3(co.get("lift"), &mut col.lift);
            parse_rgb3(co.get("gamma"), &mut col.gamma);
            parse_rgb3(co.get("gain"), &mut col.gain);
            if let Some(arr) = co.get("luma_curve").and_then(|v| v.as_array()) {
                for i in 0..5.min(arr.len()) {
                    if let Some(f) = arr[i].as_f64() {
                        col.luma_curve[i] = f.clamp(0.0, 1.0);
                    }
                }
            }
            if let Some(v) = co.get("brightness").and_then(|v| v.as_f64()) { col.brightness = v; }
            if let Some(v) = co.get("contrast").and_then(|v| v.as_f64()) { col.contrast = v; }
            if let Some(v) = co.get("saturation").and_then(|v| v.as_f64()) { col.saturation = v; }
            if let Some(v) = co.get("exposure").and_then(|v| v.as_f64()) { col.exposure = v; }
            if let Some(v) = co.get("highlights").and_then(|v| v.as_f64()) { col.highlights = v; }
            if let Some(v) = co.get("shadows").and_then(|v| v.as_f64()) { col.shadows = v; }
            if let Some(v) = co.get("whites").and_then(|v| v.as_f64()) { col.whites = v; }
            if let Some(v) = co.get("blacks").and_then(|v| v.as_f64()) { col.blacks = v; }
            if let Some(v) = co.get("temperature").and_then(|v| v.as_f64()) { col.temperature = v; }
            if let Some(v) = co.get("tint").and_then(|v| v.as_f64()) { col.tint = v; }
            if let Some(v) = co.get("vibrance").and_then(|v| v.as_f64()) { col.vibrance = v; }
            if let Some(v) = co.get("clarity").and_then(|v| v.as_f64()) { col.clarity = v; }
            if let Some(v) = co.get("dehaze").and_then(|v| v.as_f64()) { col.dehaze = v; }
            if let Some(v) = co.get("vignette").and_then(|v| v.as_f64()) { col.vignette = v; }
            if let Some(v) = co.get("sharpen").and_then(|v| v.as_f64()) { col.sharpen = v; }
            if let Some(v) = co.get("fade").and_then(|v| v.as_f64()) { col.fade = v; }
            if let Some(lp) = co.get("lut_path") {
                if lp.is_null() || lp.as_str() == Some("none") || lp.as_str() == Some("") {
                    col.lut_path = None;
                } else if let Some(s) = lp.as_str() {
                    if s.starts_with("builtin:") && !FILTER_IDS.contains(&s) && s != "builtin:kodak_warm" {
                        return Err(format!("unknown builtin filter '{}'. {}", s, suggest_id(s, FILTER_IDS)));
                    }
                    col.lut_path = Some(s.to_string());
                }
            }
            if let Some(v) = co.get("lut_intensity").and_then(|v| v.as_f64()) {
                col.lut_intensity = v.clamp(0.0, 1.0);
            }
        }
        if let Some(fval) = item.get("filter") {
            let (fid, fint) = if let Some(s) = fval.as_str() {
                (s, None)
            } else if let Some(fo) = fval.as_object() {
                (
                    fo.get("id")
                        .or_else(|| fo.get("filter_id"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("none"),
                    fo.get("intensity").and_then(|v| v.as_f64()),
                )
            } else {
                ("none", None)
            };
            if fid.is_empty() || fid == "none" {
                col.lut_path = None;
            } else {
                if fid.starts_with("builtin:") && !FILTER_IDS.contains(&fid) && fid != "builtin:kodak_warm" {
                    return Err(format!("unknown filter '{}'. {}", fid, suggest_id(fid, FILTER_IDS)));
                }
                col.lut_path = Some(fid.to_string());
                col.lut_intensity = fint.unwrap_or(0.85).clamp(0.0, 1.0);
            }
        }
        if auto_scaled_hsl {
            style_notes.push(format!(
                "auto-normalized percentage HSL values (>1.0) on '{}' into -1.0..1.0 range",
                clip_id
            ));
        }
        cmds.push(Command::SetClipColor {
            clip_id: clip_id.to_string(),
            color: col,
        });
    }

    if let Some(ao) = item.get("audio").and_then(|v| v.as_object()) {
        let volume = if ao.get("muted").and_then(|v| v.as_bool()) == Some(true) {
            Some(0.0)
        } else {
            ao.get("volume").and_then(|v| v.as_f64())
        };
        let duck_regions = ao.get("duck_regions").and_then(|v| v.as_array()).map(|arr| {
            arr.iter()
                .filter_map(|r| {
                    Some(DuckRegion {
                        start_sec: r.get("start_sec")?.as_f64()?,
                        end_sec: r.get("end_sec")?.as_f64()?,
                        gain: r.get("gain").and_then(|v| v.as_f64()).unwrap_or(0.25),
                    })
                })
                .collect::<Vec<DuckRegion>>()
        });
        cmds.push(Command::SetClipAudio {
            clip_id: clip_id.to_string(),
            volume,
            fade_in_sec: ao.get("fade_in_sec").and_then(|v| v.as_f64()),
            fade_out_sec: ao.get("fade_out_sec").and_then(|v| v.as_f64()),
            eq_low_db: ao.get("eq_low_db").and_then(|v| v.as_f64()),
            eq_mid_db: ao.get("eq_mid_db").and_then(|v| v.as_f64()),
            eq_high_db: ao.get("eq_high_db").and_then(|v| v.as_f64()),
            duck_regions,
        });
    }

    if let Some(spd) = item.get("speed").and_then(|v| v.as_f64()) {
        cmds.push(Command::SetClipSpeed {
            clip_id: clip_id.to_string(),
            speed: spd,
            reversed: item.get("reversed").and_then(|v| v.as_bool()),
            keep_duration: item.get("keep_duration").and_then(|v| v.as_bool()),
        });
    }

    if let Some(ramp_arr) = item.get("speed_ramp").and_then(|v| v.as_array()) {
        let points: Vec<SpeedPoint> = ramp_arr
            .iter()
            .filter_map(|p| {
                let tn = p
                    .get("time_norm")
                    .or_else(|| p.get("t"))
                    .and_then(|v| v.as_f64())?;
                let sp = p
                    .get("speed")
                    .or_else(|| p.get("s"))
                    .and_then(|v| v.as_f64())?;
                Some(SpeedPoint {
                    time_norm: tn,
                    speed: sp,
                })
            })
            .collect();
        cmds.push(Command::SetClipSpeedRamp {
            clip_id: clip_id.to_string(),
            points,
            keep_duration: item.get("keep_duration").and_then(|v| v.as_bool()),
        });
    }

    if let Some(trans_val) = item.get("transition") {
        let spec = if trans_val.is_null() {
            None
        } else if let Some(s) = trans_val.as_str() {
            if s.is_empty() || s == "none" {
                None
            } else {
                if !TRANSITION_IDS.contains(&s) {
                    return Err(format!("unknown transition '{}'. {}", s, suggest_id(s, TRANSITION_IDS)));
                }
                Some(TransitionSpec {
                    transition_id: s.to_string(),
                    duration_sec: 0.8,
                    params: BTreeMap::new(),
                })
            }
        } else if let Some(to) = trans_val.as_object() {
            let tid = to
                .get("transition_id")
                .or_else(|| to.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if tid.is_empty() || tid == "none" {
                None
            } else {
                if !TRANSITION_IDS.contains(&tid) {
                    return Err(format!(
                        "unknown transition '{}'. {}",
                        tid,
                        suggest_id(tid, TRANSITION_IDS)
                    ));
                }
                Some(TransitionSpec {
                    transition_id: tid.to_string(),
                    duration_sec: to
                        .get("duration_sec")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.8)
                        .clamp(0.1, 4.0),
                    params: BTreeMap::new(),
                })
            }
        } else {
            None
        };
        cmds.push(Command::SetClipTransition {
            clip_id: clip_id.to_string(),
            transition: spec,
        });
    }

    if let Some(ck_obj) = item.get("chroma_key").and_then(|v| v.as_object()) {
        let mut ck: ChromaKey = clip.chroma_key.clone();
        if let Some(v) = ck_obj.get("enabled").and_then(|v| v.as_bool()) { ck.enabled = v; }
        if let Some(v) = ck_obj.get("key_color").and_then(|v| v.as_str()) { ck.key_color = v.to_string(); }
        if let Some(v) = ck_obj.get("similarity").and_then(|v| v.as_f64()) { ck.similarity = v; }
        if let Some(v) = ck_obj.get("smoothness").and_then(|v| v.as_f64()) { ck.smoothness = v; }
        if let Some(v) = ck_obj.get("spill_suppression").and_then(|v| v.as_f64()) { ck.spill_suppression = v; }
        cmds.push(Command::SetClipChromaKey {
            clip_id: clip_id.to_string(),
            chroma_key: ck,
        });
    }

    if let Some(cm_obj) = item.get("crop_mask").and_then(|v| v.as_object()) {
        let mut m: MaskConfig = clip.mask.clone();
        if let Some(v) = cm_obj.get("shape").and_then(|v| v.as_str()) { m.shape = v.to_string(); }
        if let Some(v) = cm_obj.get("center_x").and_then(|v| v.as_f64()) { m.center_x = v; }
        if let Some(v) = cm_obj.get("center_y").and_then(|v| v.as_f64()) { m.center_y = v; }
        if let Some(v) = cm_obj.get("width").and_then(|v| v.as_f64()) { m.width = v; }
        if let Some(v) = cm_obj.get("height").and_then(|v| v.as_f64()) { m.height = v; }
        if let Some(v) = cm_obj.get("rotation_deg").and_then(|v| v.as_f64()) { m.rotation_deg = v; }
        if let Some(v) = cm_obj.get("feather").and_then(|v| v.as_f64()) { m.feather = v; }
        if let Some(v) = cm_obj.get("invert").and_then(|v| v.as_bool()) { m.invert = v; }
        cmds.push(Command::SetClipMask {
            clip_id: clip_id.to_string(),
            mask: m,
        });
    }

    if let Some(tx_obj) = item.get("text").and_then(|v| v.as_object()) {
        let bg_color = if let Some(raw_bg) = tx_obj.get("bg_color") {
            if raw_bg.is_null() || raw_bg.as_str() == Some("none") || raw_bg.as_str() == Some("") {
                Some(None)
            } else {
                raw_bg.as_str().map(|s| Some(s.to_string()))
            }
        } else {
            None
        };
        let parse_opt_str = |key: &str| -> Option<Option<String>> {
            tx_obj.get(key).map(|raw| {
                if raw.is_null() || raw.as_str() == Some("none") || raw.as_str() == Some("") {
                    None
                } else {
                    raw.as_str().map(|s| s.to_string())
                }
            })
        };
        let letter_spacing = tx_obj.get("letter_spacing").map(|raw| {
            if raw.is_null() {
                None
            } else {
                raw.as_f64()
            }
        });
        cmds.push(Command::UpdateTextClip {
            clip_id: clip_id.to_string(),
            content: tx_obj.get("content").and_then(|v| v.as_str()).map(|s| s.to_string()),
            subtitle: parse_opt_str("subtitle"),
            template_id: parse_opt_str("template_id"),
            accent_color: parse_opt_str("accent_color"),
            letter_spacing,
            font_family: tx_obj.get("font_family").and_then(|v| v.as_str()).map(|s| s.to_string()),
            font_size: tx_obj.get("font_size").and_then(|v| v.as_f64()),
            color: tx_obj.get("color").and_then(|v| v.as_str()).map(|s| s.to_string()),
            stroke_color: tx_obj.get("stroke_color").and_then(|v| v.as_str()).map(|s| s.to_string()),
            stroke_width: tx_obj.get("stroke_width").and_then(|v| v.as_f64()),
            bg_color,
            animation: tx_obj.get("animation").and_then(|v| v.as_str()).map(|s| s.to_string()),
        });
    }

    if let Some(ef_obj) = item.get("effect").and_then(|v| v.as_object()) {
        let effect_id = ef_obj.get("effect_id").and_then(|v| v.as_str()).map(|s| s.to_string());
        if let Some(ref eid) = effect_id {
            if !EFFECT_IDS.contains(&eid.as_str()) {
                return Err(format!(
                    "unknown effect_id '{}'. {}",
                    eid,
                    suggest_id(eid, EFFECT_IDS)
                ));
            }
        }
        cmds.push(Command::UpdateEffectClip {
            clip_id: clip_id.to_string(),
            effect_id,
            intensity: ef_obj.get("intensity").and_then(|v| v.as_f64()),
            params: None,
        });
    }

    if let Some(kf_obj) = item.get("keyframe").and_then(|v| v.as_object()) {
        let action = kf_obj.get("action").and_then(|v| v.as_str()).unwrap_or("upsert");
        let time_sec = kf_obj.get("time_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if action == "remove" {
            cmds.push(Command::RemoveKeyframe {
                clip_id: clip_id.to_string(),
                time_sec,
            });
        } else {
            let tr = &clip.transform;
            cmds.push(Command::UpsertKeyframe {
                clip_id: clip_id.to_string(),
                keyframe: Keyframe {
                    time_sec,
                    x: kf_obj.get("x").and_then(|v| v.as_f64()).unwrap_or(tr.x),
                    y: kf_obj.get("y").and_then(|v| v.as_f64()).unwrap_or(tr.y),
                    scale: kf_obj.get("scale").and_then(|v| v.as_f64()).unwrap_or(tr.scale),
                    rotation_deg: kf_obj
                        .get("rotation_deg")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(tr.rotation_deg),
                    opacity: kf_obj.get("opacity").and_then(|v| v.as_f64()).unwrap_or(tr.opacity),
                    easing: kf_obj
                        .get("easing")
                        .and_then(|v| v.as_str())
                        .unwrap_or("ease_in_out")
                        .to_string(),
                },
            });
        }
    }

    Ok(())
}

fn handle_style(runtime: &AppRuntime, ai_actor: Actor, args: &Value) -> Value {
    let items: Vec<Value> = if let Some(arr) = args.get("edits").and_then(|v| v.as_array()) {
        arr.clone()
    } else {
        vec![args.clone()]
    };
    if items.is_empty() {
        return tool_text_err("style 'edits' cannot be empty");
    }

    let snap = runtime.snapshot().state;
    let mut cmds: Vec<Command> = Vec::new();
    let mut style_notes: Vec<String> = Vec::new();
    for item in &items {
        if let Err(e) = build_style_commands_for_clip(&snap, item, &mut cmds, &mut style_notes) {
            return tool_text_err(e);
        }
    }
    if cmds.is_empty() {
        return tool_text_err(
            "no style fields supplied (pass transform, color, hsl, filter, audio, speed, speed_ramp, transition, chroma_key, crop_mask, text, effect, or keyframe)",
        );
    }

    let cmd = if cmds.len() == 1 {
        cmds.into_iter().next().unwrap()
    } else {
        Command::Batch {
            label: format!("Style {} updates", cmds.len()),
            commands: cmds,
        }
    };
    match runtime.dispatch(ai_actor, cmd) {
        Ok(res) => {
            let mut receipt = compact_receipt(&res);
            if !style_notes.is_empty() {
                if let Some(arr) = receipt.get_mut("warnings").and_then(|w| w.as_array_mut()) {
                    for n in style_notes {
                        arr.push(json!(n));
                    }
                } else {
                    receipt["warnings"] = json!(style_notes);
                }
            }
            tool_text_ok(receipt)
        }
        Err(e) => tool_text_err(e.to_string()),
    }
}

fn handle_mask(runtime: &AppRuntime, ai_actor: Actor, args: &Value) -> Value {
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("add");
    let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
    let geom_src = args.get("geometry").unwrap_or(args);
    let adj_src = args.get("adjustments").unwrap_or(args);

    match action {
        "add" => {
            let kind = geom_src
                .get("kind")
                .or_else(|| args.get("kind"))
                .and_then(|v| v.as_str())
                .unwrap_or("radial_gradient");
            let name = args
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or_else(|| match kind {
                    "linear_gradient" => "Linear Gradient",
                    "luminance_range" => "Luminance Range",
                    "color_range" => "Color Range",
                    _ => "Radial Mask",
                })
                .to_string();
            let geometry = parse_mask_geometry(kind, geom_src, None);
            let adjustments = merge_local_adjustments(LocalAdjustment::default(), adj_src);
            match runtime.dispatch(
                ai_actor,
                Command::AddAdjustmentMask {
                    clip_id: clip_id.to_string(),
                    name,
                    geometry,
                    invert: args.get("invert").and_then(|v| v.as_bool()),
                    amount: args.get("amount").and_then(|v| v.as_f64()),
                    adjustments: Some(adjustments),
                },
            ) {
                Ok(res) => {
                    let mut r = compact_receipt(&res);
                    if let Some(ref mid) = res.created_id {
                        r["mask_id"] = json!(mid);
                    }
                    tool_text_ok(r)
                }
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "update" => {
            let mask_id = args.get("mask_id").and_then(|v| v.as_str()).unwrap_or("");
            let existing = runtime
                .snapshot()
                .state
                .clip_by_id(clip_id)
                .and_then(|c| c.adjustment_masks.iter().find(|m| m.id == mask_id).cloned());
            let Some(prev) = existing else {
                return tool_text_err(format!("mask '{}' not found on clip '{}'", mask_id, clip_id));
            };
            let kind_str = geom_src
                .get("kind")
                .or_else(|| args.get("kind"))
                .and_then(|v| v.as_str())
                .unwrap_or(match &prev.geometry {
                    MaskGeometry::RadialGradient { .. } => "radial_gradient",
                    MaskGeometry::LinearGradient { .. } => "linear_gradient",
                    MaskGeometry::LuminanceRange { .. } => "luminance_range",
                    MaskGeometry::ColorRange { .. } => "color_range",
                });
            let next_geo = parse_mask_geometry(kind_str, geom_src, Some(&prev.geometry));
            let next_adj = merge_local_adjustments(prev.adjustments, adj_src);
            match runtime.dispatch(
                ai_actor,
                Command::UpdateAdjustmentMask {
                    clip_id: clip_id.to_string(),
                    mask_id: mask_id.to_string(),
                    name: args.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    enabled: args.get("enabled").and_then(|v| v.as_bool()),
                    invert: args.get("invert").and_then(|v| v.as_bool()),
                    amount: args.get("amount").and_then(|v| v.as_f64()),
                    geometry: Some(next_geo),
                    adjustments: Some(next_adj),
                },
            ) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "remove" => {
            let mask_id = args.get("mask_id").and_then(|v| v.as_str()).unwrap_or("");
            match runtime.dispatch(
                ai_actor,
                Command::RemoveAdjustmentMask {
                    clip_id: clip_id.to_string(),
                    mask_id: mask_id.to_string(),
                },
            ) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        other => tool_text_err(format!(
            "unknown mask action '{}'. Use: add, update, remove",
            other
        )),
    }
}

async fn handle_media_project(runtime: &AppRuntime, ai_actor: Actor, args: &Value) -> Value {
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("import");
    match action {
        "import" => {
            let Some(path) = args.get("path").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: path");
            };
            let add_to_timeline = args
                .get("add_to_timeline")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let track_id = args
                .get("track_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            match runtime
                .import_media_file(ai_actor, path.to_string(), add_to_timeline, track_id)
                .await
            {
                Ok((asset, res)) => tool_text_ok(json!({
                    "ok": true,
                    "rev": res.revision,
                    "asset": {
                        "id": asset.id,
                        "name": asset.name,
                        "kind": asset.kind,
                        "dur": round3(asset.duration_sec),
                        "w": asset.width,
                        "h": asset.height
                    },
                    "created_clip_id": res.created_id
                })),
                Err(e) => tool_text_err(e),
            }
        }
        "remove_asset" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str()).unwrap_or("");
            match runtime.dispatch(
                ai_actor,
                Command::RemoveAsset {
                    asset_id: asset_id.to_string(),
                },
            ) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "save" => {
            let Some(path) = args.get("path").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: path");
            };
            match runtime.save_project(path) {
                Ok(()) => tool_text_ok(json!({ "ok": true, "saved": path })),
                Err(e) => tool_text_err(e),
            }
        }
        "load" => {
            let Some(path) = args.get("path").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: path");
            };
            match runtime.load_project(ai_actor, path) {
                Ok(env) => tool_text_ok(json!({
                    "ok": true,
                    "name": env.state.name,
                    "clips": env.state.clips.len(),
                    "assets": env.state.assets.len()
                })),
                Err(e) => tool_text_err(e),
            }
        }
        "new_project" => {
            let name = args
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled Project")
                .to_string();
            match runtime.dispatch(
                ai_actor,
                Command::NewProject {
                    name,
                    width: args.get("width").and_then(|v| v.as_u64()).map(|n| n as u32),
                    height: args.get("height").and_then(|v| v.as_u64()).map(|n| n as u32),
                    fps: args.get("fps").and_then(|v| v.as_f64()),
                },
            ) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "rename" => {
            let Some(name) = args.get("name").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: name");
            };
            match runtime.dispatch(
                ai_actor,
                Command::RenameProject {
                    name: name.to_string(),
                },
            ) {
                Ok(res) => tool_text_ok(compact_receipt(&res)),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "export" => {
            let Some(path) = args.get("path").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: path (output .mp4 file path)");
            };
            let width = args.get("width").and_then(|v| v.as_u64()).map(|n| n as u32);
            let height = args.get("height").and_then(|v| v.as_u64()).map(|n| n as u32);
            let fps = args.get("fps").and_then(|v| v.as_f64());
            let crf = args.get("crf").and_then(|v| v.as_u64()).map(|n| n as u8);
            match runtime
                .request_frontend_export(path.to_string(), width, height, fps, crf)
                .await
            {
                Ok(done) => tool_text_ok(json!({
                    "ok": true,
                    "exported": done.output_path,
                    "size_bytes": done.size_bytes,
                    "frames_written": done.frames_written,
                    "encoder": done.encoder
                })),
                Err(e) => tool_text_err(e),
            }
        }
        other => tool_text_err(format!(
            "unknown media_project action '{}'. Use: import, remove_asset, save, load, new_project, rename, export",
            other
        )),
    }
}

fn parse_mask_geometry(kind: &str, args: &Value, prev: Option<&MaskGeometry>) -> MaskGeometry {
    let f = |k: &str, def: f64| args.get(k).and_then(|v| v.as_f64()).unwrap_or(def);
    match kind {
        "linear_gradient" => {
            let (sx, sy, ex, ey, ft) = match prev {
                Some(MaskGeometry::LinearGradient {
                    start_x,
                    start_y,
                    end_x,
                    end_y,
                    feather,
                }) => (*start_x, *start_y, *end_x, *end_y, *feather),
                _ => (0.5, 0.12, 0.5, 0.72, 0.85),
            };
            MaskGeometry::LinearGradient {
                start_x: f("start_x", sx),
                start_y: f("start_y", sy),
                end_x: f("end_x", ex),
                end_y: f("end_y", ey),
                feather: f("feather", ft),
            }
        }
        "luminance_range" => {
            let (lo, hi, sm) = match prev {
                Some(MaskGeometry::LuminanceRange {
                    min_luma,
                    max_luma,
                    smoothness,
                }) => (*min_luma, *max_luma, *smoothness),
                _ => (0.45, 0.95, 0.15),
            };
            MaskGeometry::LuminanceRange {
                min_luma: f("min_luma", lo),
                max_luma: f("max_luma", hi),
                smoothness: f("smoothness", sm),
            }
        }
        "color_range" => {
            let (hx, tol, sm) = match prev {
                Some(MaskGeometry::ColorRange {
                    target_hex,
                    tolerance,
                    smoothness,
                }) => (target_hex.as_str(), *tolerance, *smoothness),
                _ => ("#4A80C4", 0.25, 0.15),
            };
            MaskGeometry::ColorRange {
                target_hex: args
                    .get("target_hex")
                    .and_then(|v| v.as_str())
                    .unwrap_or(hx)
                    .to_string(),
                tolerance: f("tolerance", tol),
                smoothness: f("smoothness", sm),
            }
        }
        _ => {
            let (cx, cy, rx, ry, rot, ft) = match prev {
                Some(MaskGeometry::RadialGradient {
                    center_x,
                    center_y,
                    radius_x,
                    radius_y,
                    rotation_deg,
                    feather,
                }) => (*center_x, *center_y, *radius_x, *radius_y, *rotation_deg, *feather),
                _ => (0.5, 0.5, 0.35, 0.35, 0.0, 0.5),
            };
            MaskGeometry::RadialGradient {
                center_x: f("center_x", cx),
                center_y: f("center_y", cy),
                radius_x: f("radius_x", rx),
                radius_y: f("radius_y", ry),
                rotation_deg: f("rotation_deg", rot),
                feather: f("feather", ft),
            }
        }
    }
}

fn merge_local_adjustments(mut base: LocalAdjustment, args: &Value) -> LocalAdjustment {
    if let Some(v) = args.get("exposure").and_then(|v| v.as_f64()) { base.exposure = v; }
    if let Some(v) = args.get("contrast").and_then(|v| v.as_f64()) { base.contrast = v; }
    if let Some(v) = args.get("highlights").and_then(|v| v.as_f64()) { base.highlights = v; }
    if let Some(v) = args.get("shadows").and_then(|v| v.as_f64()) { base.shadows = v; }
    if let Some(v) = args.get("whites").and_then(|v| v.as_f64()) { base.whites = v; }
    if let Some(v) = args.get("blacks").and_then(|v| v.as_f64()) { base.blacks = v; }
    if let Some(v) = args.get("temperature").and_then(|v| v.as_f64()) { base.temperature = v; }
    if let Some(v) = args.get("tint").and_then(|v| v.as_f64()) { base.tint = v; }
    if let Some(v) = args.get("saturation").and_then(|v| v.as_f64()) { base.saturation = v; }
    if let Some(v) = args.get("vibrance").and_then(|v| v.as_f64()) { base.vibrance = v; }
    if let Some(v) = args.get("clarity").and_then(|v| v.as_f64()) { base.clarity = v; }
    if let Some(v) = args.get("dehaze").and_then(|v| v.as_f64()) { base.dehaze = v; }
    if let Some(v) = args.get("sharpen").and_then(|v| v.as_f64()) { base.sharpen = v; }
    base
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[tokio::test]
    async fn mcp_initialize_list_and_call_edits_live_state() {
        let rt = AppRuntime::new(PathBuf::from("target/test_proxies"));

        let init = handle_mcp_request(
            &rt,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(1)),
                method: "initialize".into(),
                params: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(init.result.unwrap()["serverInfo"]["name"], "cadence");

        let list = handle_mcp_request(
            &rt,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(2)),
                method: "tools/list".into(),
                params: None,
            },
        )
        .await
        .unwrap();
        let tools = list.result.unwrap();
        assert_eq!(tools["tools"].as_array().unwrap().len(), 5);
        let schema_bytes = serde_json::to_string(&tools).unwrap().len();
        assert!(schema_bytes < 5600, "Schema too large: {} bytes", schema_bytes);

        let add_txt = handle_mcp_request(
            &rt,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(3)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "add_text_clip",
                    "arguments": {
                        "content": "AI Generated Title",
                        "start_sec": 1.0,
                        "duration_sec": 4.0
                    }
                })),
            },
        )
        .await
        .unwrap();
        assert_eq!(add_txt.result.unwrap()["isError"], false);

        let env = rt.snapshot();
        assert_eq!(env.state.clips.len(), 1);
        assert!(env.can_undo_ai);
    }

    #[tokio::test]
    async fn mcp_perception_inspect_frame_and_remove_silences() {
        let tmp = std::env::temp_dir().join(format!("cadence_mcp_p4_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let sample = tmp.join("talk.mp4");

        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=2.4:size=320x180:rate=24",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=0.7",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=44100:cl=mono:d=0.9",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=660:duration=0.8",
                "-filter_complex",
                "[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]",
                "-map",
                "0:v",
                "-map",
                "[a]",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(&sample)
            .output()
            .expect("ffmpeg must exist");
        assert!(status.status.success());

        let rt = AppRuntime::new(tmp.join("proxies"));
        let (_, import_res) = rt
            .import_media_file(
                Actor::Ai { client: Some("test".into()) },
                sample.to_string_lossy().to_string(),
                true,
                None,
            )
            .await
            .expect("import failed");
        let clip_id = import_res.created_id.expect("clip id");

        let inspected = handle_mcp_request(
            &rt,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "inspect",
                    "arguments": { "what": "frame", "time_sec": 0.4, "max_width": 320 }
                })),
            },
        )
        .await
        .unwrap();
        let res = inspected.result.unwrap();
        assert_eq!(res["isError"], false);
        assert_eq!(res["content"][0]["type"], "image");
        assert_eq!(res["content"][0]["mimeType"], "image/jpeg");
        assert!(res["content"][0]["data"].as_str().unwrap().len() > 200);

        let rm = handle_mcp_request(
            &rt,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(11)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "remove_silences",
                    "arguments": { "clip_id": clip_id, "noise_db": -35.0, "min_duration_sec": 0.4 }
                })),
            },
        )
        .await
        .unwrap();
        assert_eq!(rm.result.unwrap()["isError"], false);
        assert!(rt.snapshot().state.clips.len() >= 2);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn mcp_creative_catalog_and_mask_tools() {
        let rt = AppRuntime::new(PathBuf::from("target/test_proxies_cat"));
        let cat = execute_mcp_tool(&rt, "list_creative_catalog", json!({})).await;
        assert_eq!(cat["isError"], false);
        let parsed: Value =
            serde_json::from_str(cat["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(parsed["effects"].as_array().unwrap().len(), 26);
        assert_eq!(parsed["transitions"].as_array().unwrap().len(), 24);
        assert_eq!(parsed["filters"].as_array().unwrap().len(), 22);
        assert_eq!(parsed["mask_kinds"].as_array().unwrap().len(), 4);

        let asset = acut_core::MediaAsset {
            id: "a_cat".into(),
            path: "C:/nonexistent/demo.mp4".into(),
            name: "demo.mp4".into(),
            kind: acut_core::MediaKind::Video,
            duration_sec: 10.0,
            width: 1920,
            height: 1080,
            fps: 30.0,
            has_audio: false,
            video_codec: Some("h264".into()),
            audio_codec: None,
            thumbnail_path: None,
            proxy_path: None,
            proxy_ready: true,
            waveform_peaks: vec![0.1; 240],
            beat_times: vec![],
        };
        rt.dispatch(Actor::Human, Command::RegisterAsset { asset })
            .unwrap();
        let added = rt
            .dispatch(
                Actor::Human,
                Command::AddMediaClip {
                    track_id: "track_video_1".into(),
                    asset_id: "a_cat".into(),
                    start_sec: 0.0,
                    duration_sec: Some(5.0),
                    source_start_sec: None,
                    name: None,
                },
            )
            .unwrap();
        let clip_id = added.created_id.unwrap();

        let filt = execute_mcp_tool(
            &rt,
            "apply_filter_preset",
            json!({ "clip_id": clip_id, "filter_id": "builtin:kodak_portra", "intensity": 0.9 }),
        )
        .await;
        assert_eq!(filt["isError"], false);

        let masked = execute_mcp_tool(
            &rt,
            "add_adjustment_mask",
            json!({
                "clip_id": clip_id,
                "name": "Subject Warm",
                "kind": "radial_gradient",
                "exposure": 0.35,
                "clarity": 0.25
            }),
        )
        .await;
        assert_eq!(masked["isError"], false);
        let mask_res: Value =
            serde_json::from_str(masked["content"][0]["text"].as_str().unwrap()).unwrap();
        let mask_id = mask_res["mask_id"].as_str().unwrap().to_string();

        let upd = execute_mcp_tool(
            &rt,
            "update_adjustment_mask",
            json!({
                "clip_id": clip_id,
                "mask_id": mask_id,
                "invert": true,
                "dehaze": 0.3
            }),
        )
        .await;
        assert_eq!(upd["isError"], false);

        let snap = rt.snapshot().state;
        let clip = snap.clip_by_id(&clip_id).unwrap();
        assert_eq!(clip.color.lut_path.as_deref(), Some("builtin:kodak_portra"));
        assert_eq!(clip.adjustment_masks.len(), 1);
        assert!(clip.adjustment_masks[0].invert);
        assert!((clip.adjustment_masks[0].adjustments.dehaze - 0.3).abs() < 0.001);
    }

    #[tokio::test]
    async fn mcp_consolidated_five_tools_full_parity_and_sparse_state() {
        let rt = AppRuntime::new(PathBuf::from("target/test_proxies_5"));
        let asset = acut_core::MediaAsset {
            id: "a_1".into(),
            path: "C:/nonexistent/hero.mp4".into(),
            name: "hero.mp4".into(),
            kind: acut_core::MediaKind::Video,
            duration_sec: 12.0,
            width: 1920,
            height: 1080,
            fps: 30.0,
            has_audio: true,
            video_codec: Some("h264".into()),
            audio_codec: Some("aac".into()),
            thumbnail_path: Some("thumb.jpg".into()),
            proxy_path: Some("proxy.mp4".into()),
            proxy_ready: true,
            waveform_peaks: vec![0.5; 240],
            beat_times: vec![],
        };
        rt.dispatch(Actor::Human, Command::RegisterAsset { asset })
            .unwrap();

        let tl = execute_mcp_tool(
            &rt,
            "timeline",
            json!({
                "ops": [
                    { "op": "project_settings", "width": 1080, "height": 1920 },
                    { "op": "add_media", "asset_id": "a_1", "start_sec": 0.0, "duration_sec": 6.0 },
                    { "op": "add_text", "content": "Intro", "start_sec": 0.0, "duration_sec": 2.0 },
                    { "op": "add_effect", "effect_id": "bloom", "start_sec": 0.0, "duration_sec": 3.0 }
                ]
            }),
        )
        .await;
        assert_eq!(tl["isError"], false);

        let summary_res = execute_mcp_tool(&rt, "inspect", json!({ "what": "summary" })).await;
        let summary_txt = summary_res["content"][0]["text"].as_str().unwrap();
        assert!(!summary_txt.contains("waveform_peaks"));
        assert!(!summary_txt.contains("proxy.mp4"));
        let parsed: Value = serde_json::from_str(summary_txt).unwrap();
        assert_eq!(parsed["w"], 1080);
        assert_eq!(parsed["h"], 1920);
        let media_clip_id = parsed["clips"][0]["id"].as_str().unwrap().to_string();

        let st_res = execute_mcp_tool(
            &rt,
            "style",
            json!({
                "clip_id": media_clip_id,
                "transform": { "scale": 1.15, "rotation_deg": 2.5, "opacity": 0.95 },
                "color": { "exposure": 0.25, "highlights": -0.3, "clarity": 0.2 },
                "filter": { "id": "builtin:cinestill_800t", "intensity": 0.8 },
                "audio": { "volume": 0.7, "fade_in_sec": 0.5 },
                "speed": 1.5,
                "transition": { "transition_id": "whip_pan_left", "duration_sec": 0.6 },
                "keyframe": { "action": "upsert", "time_sec": 1.0, "scale": 1.25 }
            }),
        )
        .await;
        assert_eq!(st_res["isError"], false);

        let bad_ef = execute_mcp_tool(
            &rt,
            "timeline",
            json!({ "ops": [{ "op": "add_effect", "effect_id": "bloom_glow_bad" }] }),
        )
        .await;
        assert_eq!(bad_ef["isError"], true);
        assert!(bad_ef["content"][0]["text"].as_str().unwrap().contains("bloom"));

        // Adjustment layer, built-in SFX synthesizer, and percentage HSL auto-normalization
        let adj_res = execute_mcp_tool(
            &rt,
            "timeline",
            json!({
                "ops": [
                    { "op": "add_adjustment", "name": "Master Look", "start_sec": 0.0, "duration_sec": 6.0 },
                    { "op": "add_sfx", "sfx_id": "sub_drop", "start_sec": 1.2, "volume": 0.85 }
                ]
            }),
        )
        .await;
        assert_eq!(adj_res["isError"], false);

        let adj_id = rt
            .snapshot()
            .state
            .clips
            .iter()
            .find(|c| matches!(c.kind, ClipKind::Adjustment {}))
            .unwrap()
            .id
            .clone();

        let grade_adj = execute_mcp_tool(
            &rt,
            "style",
            json!({
                "clip_id": adj_id,
                "color": {
                    "lift": [-0.04, 0.01, 0.05],
                    "gain": [0.06, 0.02, -0.04],
                    "luma_curve": [0.03, 0.22, 0.50, 0.78, 0.98],
                    "hsl": { "orange": { "sat": 30.0, "lum": 10.0 } }
                }
            }),
        )
        .await;
        assert_eq!(grade_adj["isError"], false);
        let grade_txt = grade_adj["content"][0]["text"].as_str().unwrap();
        assert!(grade_txt.contains("auto-normalized"));
        let adj_clip = rt.snapshot().state.clip_by_id(&adj_id).unwrap().clone();
        assert!((adj_clip.color.hsl.orange.sat - 0.30).abs() < 0.001);
    }
}
