use crate::runtime::AppRuntime;
use acut_core::{Actor, ColorGrade, Command, LocalAdjustment, MaskGeometry, TransitionSpec};
use schemars::schema_for;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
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

pub fn mcp_tool_definitions() -> Value {
    let command_schema = serde_json::to_value(schema_for!(Command)).unwrap_or_else(|_| json!({}));

    json!([
        {
            "name": "get_project_state",
            "description": "Returns the complete live A-Cut Desktop project state including tracks, clips, media assets, playhead position, zoom, and undo availability.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "get_action_log",
            "description": "Returns recent human and AI editing actions recorded on the project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "description": "Max entries to return (default 25)." }
                }
            }
        },
        {
            "name": "import_media",
            "description": "Imports a local video, image, or audio file using real ffprobe metadata extraction, starts background all-keyframe scrub proxy creation, and optionally appends it to the timeline.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string", "description": "Absolute local file path to video, image, or audio." },
                    "add_to_timeline": { "type": "boolean", "description": "Whether to append the imported media to a track immediately (default true)." },
                    "track_id": { "type": "string", "description": "Optional target track ID (defaults to track_video_1 or track_audio_1)." }
                }
            }
        },
        {
            "name": "dispatch_command",
            "description": "Executes any single typed A-Cut editor command directly on the live project with full GUI parity.",
            "inputSchema": {
                "type": "object",
                "required": ["payload"],
                "properties": {
                    "payload": command_schema
                }
            }
        },
        {
            "name": "dispatch_batch",
            "description": "Executes multiple A-Cut editor commands atomically as a single undoable AI batch checkpoint.",
            "inputSchema": {
                "type": "object",
                "required": ["label", "commands"],
                "properties": {
                    "label": { "type": "string", "description": "Short summary shown in the human AI Activity Feed and Undo stack." },
                    "commands": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Ordered list of Command JSON objects."
                    }
                }
            }
        },
        {
            "name": "split_clip",
            "description": "Splits a clip at an exact timeline timestamp in seconds.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "at_sec"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "at_sec": { "type": "number" }
                }
            }
        },
        {
            "name": "trim_clip",
            "description": "Trims or extends either edge (start or end) of any video, overlay, audio, text, or effect clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "edge", "delta_sec"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "edge": { "type": "string", "enum": ["start", "end"] },
                    "delta_sec": { "type": "number" }
                }
            }
        },
        {
            "name": "move_clip",
            "description": "Moves a clip to a new start timestamp and optional destination track.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "start_sec"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "start_sec": { "type": "number" },
                    "track_id": { "type": "string" }
                }
            }
        },
        {
            "name": "delete_clip",
            "description": "Deletes a clip from the timeline.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id"],
                "properties": {
                    "clip_id": { "type": "string" }
                }
            }
        },
        {
            "name": "remove_asset",
            "description": "Removes an imported media asset from Project Media along with any clips referencing it, and cancels any background proxy jobs.",
            "inputSchema": {
                "type": "object",
                "required": ["asset_id"],
                "properties": {
                    "asset_id": { "type": "string" }
                }
            }
        },
        {
            "name": "add_text_clip",
            "description": "Adds a styled text or caption clip onto a text track.",
            "inputSchema": {
                "type": "object",
                "required": ["content", "start_sec", "duration_sec"],
                "properties": {
                    "track_id": { "type": "string" },
                    "content": { "type": "string" },
                    "start_sec": { "type": "number" },
                    "duration_sec": { "type": "number" },
                    "font_size": { "type": "number" },
                    "color": { "type": "string" },
                    "animation": { "type": "string" }
                }
            }
        },
        {
            "name": "add_effect_clip",
            "description": "Adds a timeline GPU shader effect span that can be positioned and extended freely.",
            "inputSchema": {
                "type": "object",
                "required": ["effect_id", "name", "start_sec", "duration_sec"],
                "properties": {
                    "track_id": { "type": "string" },
                    "effect_id": { "type": "string" },
                    "name": { "type": "string" },
                    "start_sec": { "type": "number" },
                    "duration_sec": { "type": "number" },
                    "intensity": { "type": "number" }
                }
            }
        },
        {
            "name": "set_clip_transition",
            "description": "Sets or clears a GPU transition at the outgoing cut of a clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "transition_id": { "type": "string", "description": "Transition shader ID, or omit/null to clear." },
                    "duration_sec": { "type": "number" }
                }
            }
        },
        {
            "name": "set_clip_color",
            "description": "Adjusts Lightroom-style tone/color grading parameters or assigns a 3D .cube or built-in filter LUT on a clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "exposure": { "type": "number" },
                    "brightness": { "type": "number" },
                    "contrast": { "type": "number" },
                    "highlights": { "type": "number" },
                    "shadows": { "type": "number" },
                    "whites": { "type": "number" },
                    "blacks": { "type": "number" },
                    "temperature": { "type": "number" },
                    "tint": { "type": "number" },
                    "vibrance": { "type": "number" },
                    "saturation": { "type": "number" },
                    "clarity": { "type": "number" },
                    "dehaze": { "type": "number" },
                    "vignette": { "type": "number" },
                    "sharpen": { "type": "number" },
                    "fade": { "type": "number" },
                    "lut_path": { "type": "string" },
                    "lut_intensity": { "type": "number" }
                }
            }
        },
        {
            "name": "apply_filter_preset",
            "description": "Applies one of the 20 built-in 3D LUT cinema/film filters (e.g. 'builtin:kodak_portra', 'builtin:cinestill_800t', 'builtin:teal_orange', 'builtin:moody_matte', 'none' to clear) onto a clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "filter_id"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "filter_id": { "type": "string", "description": "Filter LUT id from list_creative_catalog, or 'none' to clear." },
                    "intensity": { "type": "number", "description": "Filter blend strength 0.0..=1.0 (default 0.85)." }
                }
            }
        },
        {
            "name": "list_creative_catalog",
            "description": "Returns all valid effect_id, transition_id, built-in 3D LUT filter_id, and Lightroom mask types supported by Cadence.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "add_adjustment_mask",
            "description": "Adds a Lightroom Mobile-style selective local adjustment mask (radial_gradient, linear_gradient, luminance_range, or color_range) with local Light/Color/Presence sliders to a clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "kind"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "name": { "type": "string" },
                    "kind": { "type": "string", "enum": ["radial_gradient", "linear_gradient", "luminance_range", "color_range"] },
                    "invert": { "type": "boolean" },
                    "amount": { "type": "number" },
                    "center_x": { "type": "number" },
                    "center_y": { "type": "number" },
                    "radius_x": { "type": "number" },
                    "radius_y": { "type": "number" },
                    "rotation_deg": { "type": "number" },
                    "start_x": { "type": "number" },
                    "start_y": { "type": "number" },
                    "end_x": { "type": "number" },
                    "end_y": { "type": "number" },
                    "feather": { "type": "number" },
                    "min_luma": { "type": "number" },
                    "max_luma": { "type": "number" },
                    "smoothness": { "type": "number" },
                    "target_hex": { "type": "string" },
                    "tolerance": { "type": "number" },
                    "exposure": { "type": "number" },
                    "contrast": { "type": "number" },
                    "highlights": { "type": "number" },
                    "shadows": { "type": "number" },
                    "whites": { "type": "number" },
                    "blacks": { "type": "number" },
                    "temperature": { "type": "number" },
                    "tint": { "type": "number" },
                    "saturation": { "type": "number" },
                    "vibrance": { "type": "number" },
                    "clarity": { "type": "number" },
                    "dehaze": { "type": "number" },
                    "sharpen": { "type": "number" }
                }
            }
        },
        {
            "name": "update_adjustment_mask",
            "description": "Updates geometry, invert, enabled, or local Light/Color/Presence adjustments of an existing selective mask on a clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "mask_id"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "mask_id": { "type": "string" },
                    "name": { "type": "string" },
                    "enabled": { "type": "boolean" },
                    "invert": { "type": "boolean" },
                    "amount": { "type": "number" },
                    "center_x": { "type": "number" },
                    "center_y": { "type": "number" },
                    "radius_x": { "type": "number" },
                    "radius_y": { "type": "number" },
                    "rotation_deg": { "type": "number" },
                    "start_x": { "type": "number" },
                    "start_y": { "type": "number" },
                    "end_x": { "type": "number" },
                    "end_y": { "type": "number" },
                    "feather": { "type": "number" },
                    "min_luma": { "type": "number" },
                    "max_luma": { "type": "number" },
                    "smoothness": { "type": "number" },
                    "target_hex": { "type": "string" },
                    "tolerance": { "type": "number" },
                    "exposure": { "type": "number" },
                    "contrast": { "type": "number" },
                    "highlights": { "type": "number" },
                    "shadows": { "type": "number" },
                    "whites": { "type": "number" },
                    "blacks": { "type": "number" },
                    "temperature": { "type": "number" },
                    "tint": { "type": "number" },
                    "saturation": { "type": "number" },
                    "vibrance": { "type": "number" },
                    "clarity": { "type": "number" },
                    "dehaze": { "type": "number" },
                    "sharpen": { "type": "number" }
                }
            }
        },
        {
            "name": "remove_adjustment_mask",
            "description": "Removes a selective adjustment mask by mask_id from a clip.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id", "mask_id"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "mask_id": { "type": "string" }
                }
            }
        },
        {
            "name": "set_playhead",
            "description": "Moves the timeline playhead to a specific timestamp in seconds.",
            "inputSchema": {
                "type": "object",
                "required": ["sec"],
                "properties": {
                    "sec": { "type": "number" }
                }
            }
        },
        {
            "name": "undo_last_ai_action",
            "description": "Rolls back the most recent AI edit or AI batch cleanly.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "inspect_frame",
            "description": "Renders and returns the exact composited video frame at time_sec (with color grade, 3D LUTs, chroma key, masks, transitions, effects, and text) as a JPEG image so the AI can visually verify its edits.",
            "inputSchema": {
                "type": "object",
                "required": ["time_sec"],
                "properties": {
                    "time_sec": { "type": "number", "description": "Timeline timestamp in seconds." },
                    "max_width": { "type": "integer", "description": "Maximum JPEG width in pixels (default 960)." }
                }
            }
        },
        {
            "name": "detect_silences",
            "description": "Runs FFmpeg silencedetect on an asset or clip and returns both silent dead-air spans and audible speech segments.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "noise_db": { "type": "number", "description": "Silence threshold in dB (default -35)." },
                    "min_duration_sec": { "type": "number", "description": "Minimum silence duration in seconds (default 0.45)." }
                }
            }
        },
        {
            "name": "remove_silences",
            "description": "Automatically detects and cuts dead air from a media clip in a single undoable atomic batch, packing remaining speech segments cleanly.",
            "inputSchema": {
                "type": "object",
                "required": ["clip_id"],
                "properties": {
                    "clip_id": { "type": "string" },
                    "noise_db": { "type": "number", "description": "Silence threshold in dB (default -35)." },
                    "min_duration_sec": { "type": "number", "description": "Minimum silence duration in seconds (default 0.45)." },
                    "pad_sec": { "type": "number", "description": "Padding around speech cuts in seconds (default 0.06)." }
                }
            }
        },
        {
            "name": "detect_scenes",
            "description": "Detects visual scene/shot cuts in a video asset or clip using FFmpeg scene change detection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "threshold": { "type": "number", "description": "Scene change sensitivity 0.05..0.95 (default 0.32)." }
                }
            }
        },
        {
            "name": "detect_beats",
            "description": "Detects audio beat onsets and estimates BPM for music-synced cutting.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "min_interval_sec": { "type": "number", "description": "Minimum spacing between beats (default 0.24)." },
                    "sensitivity": { "type": "number", "description": "Beat sensitivity 0.1..1.0 (default 0.65)." }
                }
            }
        },
        {
            "name": "save_project",
            "description": "Saves the current Cadence project to a local .cadence JSON file.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string" }
                }
            }
        },
        {
            "name": "load_project",
            "description": "Loads a saved .cadence project file into the live workspace.",
            "inputSchema": {
                "type": "object",
                "required": ["path"],
                "properties": {
                    "path": { "type": "string" }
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
                "text": serde_json::to_string_pretty(&payload).unwrap_or_default()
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

pub async fn handle_mcp_request(runtime: &AppRuntime, req: JsonRpcRequest) -> Option<JsonRpcResponse> {
    // Notifications do not receive responses in JSON-RPC 2.0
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
        "get_project_state" => {
            let env = runtime.snapshot();
            tool_text_ok(json!({
                "project": env.state,
                "total_duration_sec": env.state.total_duration_sec(),
                "can_undo": env.can_undo,
                "can_redo": env.can_redo,
                "can_undo_ai": env.can_undo_ai
            }))
        }
        "get_action_log" => {
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(25) as usize;
            let env = runtime.snapshot();
            let len = env.action_log.len();
            let slice = &env.action_log[len.saturating_sub(limit)..];
            tool_text_ok(json!({ "actions": slice }))
        }
        "import_media" => {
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
                    "asset": asset,
                    "created_clip_id": res.created_id,
                    "revision": res.revision,
                    "summary": res.summary
                })),
                Err(e) => tool_text_err(e),
            }
        }
        "dispatch_command" => {
            let Some(payload) = args.get("payload").cloned() else {
                return tool_text_err("missing required field: payload");
            };
            let cmd: Command = match serde_json::from_value(payload) {
                Ok(c) => c,
                Err(e) => return tool_text_err(format!("invalid command payload: {}", e)),
            };
            match runtime.dispatch(ai_actor, cmd) {
                Ok(res) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "created_id": res.created_id
                })),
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
                Ok(res) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "created_id": res.created_id
                })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "split_clip" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let Some(at_sec) = args.get("at_sec").and_then(|v| v.as_f64()) else {
                return tool_text_err("missing required field: at_sec");
            };
            match runtime.dispatch(
                ai_actor,
                Command::SplitClip {
                    clip_id: clip_id.to_string(),
                    at_sec,
                },
            ) {
                Ok(res) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "right_clip_id": res.created_id
                })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "trim_clip" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let edge = args.get("edge").and_then(|v| v.as_str()).unwrap_or("end");
            let Some(delta_sec) = args.get("delta_sec").and_then(|v| v.as_f64()) else {
                return tool_text_err("missing required field: delta_sec");
            };
            let cmd = if edge == "start" {
                Command::TrimClipStart {
                    clip_id: clip_id.to_string(),
                    delta_sec,
                }
            } else {
                Command::TrimClipEnd {
                    clip_id: clip_id.to_string(),
                    delta_sec,
                }
            };
            match runtime.dispatch(ai_actor, cmd) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "move_clip" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let Some(start_sec) = args.get("start_sec").and_then(|v| v.as_f64()) else {
                return tool_text_err("missing required field: start_sec");
            };
            let track_id = args
                .get("track_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            match runtime.dispatch(
                ai_actor,
                Command::MoveClip {
                    clip_id: clip_id.to_string(),
                    track_id,
                    start_sec,
                },
            ) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "delete_clip" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            match runtime.dispatch(
                ai_actor,
                Command::DeleteClip {
                    clip_id: clip_id.to_string(),
                },
            ) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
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
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "add_text_clip" => {
            let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let start_sec = args.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let duration_sec = args.get("duration_sec").and_then(|v| v.as_f64()).unwrap_or(3.0);
            let track_id = args
                .get("track_id")
                .and_then(|v| v.as_str())
                .unwrap_or("track_text_1")
                .to_string();
            match runtime.dispatch(
                ai_actor,
                Command::AddTextClip {
                    track_id,
                    content: content.to_string(),
                    start_sec,
                    duration_sec,
                    font_size: args.get("font_size").and_then(|v| v.as_f64()),
                    color: args.get("color").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    bg_color: args.get("bg_color").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    animation: args.get("animation").and_then(|v| v.as_str()).map(|s| s.to_string()),
                },
            ) {
                Ok(res) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "clip_id": res.created_id
                })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "add_effect_clip" => {
            let effect_id = args.get("effect_id").and_then(|v| v.as_str()).unwrap_or("rgb_glitch");
            let name = args.get("name").and_then(|v| v.as_str()).unwrap_or(effect_id);
            let start_sec = args.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let duration_sec = args.get("duration_sec").and_then(|v| v.as_f64()).unwrap_or(3.0);
            let track_id = args
                .get("track_id")
                .and_then(|v| v.as_str())
                .unwrap_or("track_effect_1")
                .to_string();
            match runtime.dispatch(
                ai_actor,
                Command::AddEffectClip {
                    track_id,
                    effect_id: effect_id.to_string(),
                    name: name.to_string(),
                    start_sec,
                    duration_sec,
                    intensity: args.get("intensity").and_then(|v| v.as_f64()),
                    params: BTreeMap::new(),
                },
            ) {
                Ok(res) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "clip_id": res.created_id
                })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "set_clip_transition" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let transition = args
                .get("transition_id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty() && *s != "none")
                .map(|tid| TransitionSpec {
                    transition_id: tid.to_string(),
                    duration_sec: args
                        .get("duration_sec")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.8)
                        .clamp(0.1, 4.0),
                    params: BTreeMap::new(),
                });
            match runtime.dispatch(
                ai_actor,
                Command::SetClipTransition {
                    clip_id: clip_id.to_string(),
                    transition,
                },
            ) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "set_clip_color" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let current = runtime
                .snapshot()
                .state
                .clip_by_id(clip_id)
                .map(|c| c.color.clone())
                .unwrap_or_default();
            let color = ColorGrade {
                brightness: args.get("brightness").and_then(|v| v.as_f64()).unwrap_or(current.brightness),
                contrast: args.get("contrast").and_then(|v| v.as_f64()).unwrap_or(current.contrast),
                saturation: args.get("saturation").and_then(|v| v.as_f64()).unwrap_or(current.saturation),
                exposure: args.get("exposure").and_then(|v| v.as_f64()).unwrap_or(current.exposure),
                highlights: args.get("highlights").and_then(|v| v.as_f64()).unwrap_or(current.highlights),
                shadows: args.get("shadows").and_then(|v| v.as_f64()).unwrap_or(current.shadows),
                whites: args.get("whites").and_then(|v| v.as_f64()).unwrap_or(current.whites),
                blacks: args.get("blacks").and_then(|v| v.as_f64()).unwrap_or(current.blacks),
                temperature: args.get("temperature").and_then(|v| v.as_f64()).unwrap_or(current.temperature),
                tint: args.get("tint").and_then(|v| v.as_f64()).unwrap_or(current.tint),
                vibrance: args.get("vibrance").and_then(|v| v.as_f64()).unwrap_or(current.vibrance),
                clarity: args.get("clarity").and_then(|v| v.as_f64()).unwrap_or(current.clarity),
                dehaze: args.get("dehaze").and_then(|v| v.as_f64()).unwrap_or(current.dehaze),
                vignette: args.get("vignette").and_then(|v| v.as_f64()).unwrap_or(current.vignette),
                sharpen: args.get("sharpen").and_then(|v| v.as_f64()).unwrap_or(current.sharpen),
                fade: args.get("fade").and_then(|v| v.as_f64()).unwrap_or(current.fade),
                lut_path: args
                    .get("lut_path")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or(current.lut_path),
                lut_intensity: args
                    .get("lut_intensity")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(current.lut_intensity),
            };
            match runtime.dispatch(
                ai_actor,
                Command::SetClipColor {
                    clip_id: clip_id.to_string(),
                    color,
                },
            ) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "apply_filter_preset" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let filter_id = args.get("filter_id").and_then(|v| v.as_str()).unwrap_or("none");
            let mut color = runtime
                .snapshot()
                .state
                .clip_by_id(clip_id)
                .map(|c| c.color.clone())
                .unwrap_or_default();
            if filter_id.is_empty() || filter_id == "none" {
                color.lut_path = None;
            } else {
                color.lut_path = Some(filter_id.to_string());
                color.lut_intensity = args
                    .get("intensity")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.85)
                    .clamp(0.0, 1.0);
            }
            match runtime.dispatch(
                ai_actor,
                Command::SetClipColor {
                    clip_id: clip_id.to_string(),
                    color,
                },
            ) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "list_creative_catalog" => tool_text_ok(json!({
            "effects": [
                "bloom", "halation", "radial_blur", "motion_blur", "chromatic", "rgb_glitch",
                "vhs", "crt", "fisheye", "prism", "blur", "vignette", "grain", "neon_edge",
                "camera_shake", "letterbox", "anamorphic_flare", "light_leaks", "orton_glow",
                "tilt_shift", "film_weave", "color_isolation", "duotone", "thermal", "halftone",
                "underwater"
            ],
            "transitions": [
                "crossfade", "directional_wipe", "circle_open", "cross_zoom", "dreamy_zoom",
                "radial", "swirl", "glitch_displace", "burn", "pixelize", "cube_spin", "page_curl",
                "whip_pan_left", "whip_pan_right", "whip_pan_up", "whip_pan_down", "flash_white",
                "light_leak_sweep", "luma_fade", "spin_blur", "shutter_blinds", "morph_ripple",
                "glitch_slice", "split_push"
            ],
            "filters": [
                "builtin:teal_orange", "builtin:kodak_2383", "builtin:bleach_bypass",
                "builtin:blockbuster_gold", "builtin:cyber_neon", "builtin:kodak_portra",
                "builtin:cinestill_800t", "builtin:fuji_velvia", "builtin:fuji_eterna",
                "builtin:vintage_16mm", "builtin:moody_matte", "builtin:golden_hour",
                "builtin:arctic_cold", "builtin:emerald_cinema", "builtin:warm_pastel",
                "builtin:noir_contrast", "builtin:silver_gelatin", "builtin:sepia_archive",
                "builtin:infrared_aero", "builtin:sunset_vapor"
            ],
            "mask_kinds": [
                "radial_gradient", "linear_gradient", "luminance_range", "color_range"
            ]
        })),
        "add_adjustment_mask" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let kind = args.get("kind").and_then(|v| v.as_str()).unwrap_or("radial_gradient");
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
            let geometry = parse_mask_geometry(kind, &args, None);
            let adjustments = merge_local_adjustments(LocalAdjustment::default(), &args);
            let invert = args.get("invert").and_then(|v| v.as_bool());
            let amount = args.get("amount").and_then(|v| v.as_f64());

            match runtime.dispatch(
                ai_actor,
                Command::AddAdjustmentMask {
                    clip_id: clip_id.to_string(),
                    name,
                    geometry,
                    invert,
                    amount,
                    adjustments: Some(adjustments),
                },
            ) {
                Ok(res) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "mask_id": res.created_id
                })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "update_adjustment_mask" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let mask_id = args.get("mask_id").and_then(|v| v.as_str()).unwrap_or("");
            let existing = runtime
                .snapshot()
                .state
                .clip_by_id(clip_id)
                .and_then(|c| c.adjustment_masks.iter().find(|m| m.id == mask_id).cloned());
            let Some(prev) = existing else {
                return tool_text_err(format!("mask '{}' not found on clip '{}'", mask_id, clip_id));
            };
            let kind_str = args
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or(match &prev.geometry {
                    MaskGeometry::RadialGradient { .. } => "radial_gradient",
                    MaskGeometry::LinearGradient { .. } => "linear_gradient",
                    MaskGeometry::LuminanceRange { .. } => "luminance_range",
                    MaskGeometry::ColorRange { .. } => "color_range",
                });
            let next_geo = parse_mask_geometry(kind_str, &args, Some(&prev.geometry));
            let next_adj = merge_local_adjustments(prev.adjustments, &args);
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
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "remove_adjustment_mask" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let mask_id = args.get("mask_id").and_then(|v| v.as_str()).unwrap_or("");
            match runtime.dispatch(
                ai_actor,
                Command::RemoveAdjustmentMask {
                    clip_id: clip_id.to_string(),
                    mask_id: mask_id.to_string(),
                },
            ) {
                Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "set_playhead" => {
            let sec = args.get("sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
            match runtime.dispatch(ai_actor, Command::SetPlayhead { sec }) {
                Ok(res) => tool_text_ok(json!({ "playhead_sec": res.state.playhead_sec })),
                Err(e) => tool_text_err(e.to_string()),
            }
        }
        "undo_last_ai_action" => match runtime.dispatch(ai_actor, Command::UndoLastAiAction) {
            Ok(res) => tool_text_ok(json!({ "revision": res.revision, "summary": res.summary })),
            Err(e) => tool_text_err(e.to_string()),
        },
        "inspect_frame" => {
            let time_sec = args.get("time_sec").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let max_width = args.get("max_width").and_then(|v| v.as_u64()).unwrap_or(960) as u32;
            match runtime.inspect_frame(time_sec, max_width).await {
                Ok(frame) => json!({
                    "content": [
                        {
                            "type": "image",
                            "data": frame.base64_jpeg,
                            "mimeType": frame.mime_type
                        },
                        {
                            "type": "text",
                            "text": serde_json::to_string(&json!({
                                "source": frame.source,
                                "time_sec": frame.time_sec
                            })).unwrap_or_default()
                        }
                    ],
                    "isError": false
                }),
                Err(e) => tool_text_err(e),
            }
        }
        "detect_silences" => {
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
        "remove_silences" => {
            let clip_id = args.get("clip_id").and_then(|v| v.as_str()).unwrap_or("");
            let noise_db = args.get("noise_db").and_then(|v| v.as_f64()).unwrap_or(-35.0);
            let min_dur = args
                .get("min_duration_sec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.45);
            let pad_sec = args.get("pad_sec").and_then(|v| v.as_f64()).unwrap_or(0.06);
            match runtime
                .remove_silences_from_clip(ai_actor, clip_id, noise_db, min_dur, pad_sec)
                .await
            {
                Ok((analysis, res)) => tool_text_ok(json!({
                    "revision": res.revision,
                    "summary": res.summary,
                    "removed_silences": analysis.silences.len(),
                    "total_silence_removed_sec": analysis.total_silence_sec
                })),
                Err(e) => tool_text_err(e),
            }
        }
        "detect_scenes" => {
            let asset_id = args.get("asset_id").and_then(|v| v.as_str());
            let clip_id = args.get("clip_id").and_then(|v| v.as_str());
            let threshold = args.get("threshold").and_then(|v| v.as_f64()).unwrap_or(0.32);
            match runtime.analyze_scenes(asset_id, clip_id, threshold).await {
                Ok(res) => tool_text_ok(serde_json::to_value(res).unwrap_or_default()),
                Err(e) => tool_text_err(e),
            }
        }
        "detect_beats" => {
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
        "save_project" => {
            let Some(path) = args.get("path").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: path");
            };
            match runtime.save_project(path) {
                Ok(()) => tool_text_ok(json!({ "saved": path })),
                Err(e) => tool_text_err(e),
            }
        }
        "load_project" => {
            let Some(path) = args.get("path").and_then(|v| v.as_str()) else {
                return tool_text_err("missing required field: path");
            };
            match runtime.load_project(ai_actor, path) {
                Ok(env) => tool_text_ok(json!({
                    "project_name": env.state.name,
                    "clips": env.state.clips.len(),
                    "assets": env.state.assets.len()
                })),
                Err(e) => tool_text_err(e),
            }
        }
        other => tool_text_err(format!("unknown tool: {}", other)),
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
                _ => (0.0, -0.8, 0.0, 0.2, 0.55),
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
                _ => (0.45, 1.0, 0.22),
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
                _ => ("#3B82F6", 0.28, 0.22),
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
                _ => (0.0, 0.0, 0.45, 0.45, 0.0, 0.55),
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
        assert!(list.result.unwrap()["tools"].as_array().unwrap().len() >= 14);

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

        // 1. Call MCP inspect_frame (headless fallback) -> returns native image content block
        let inspected = handle_mcp_request(
            &rt,
            JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(10)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "inspect_frame",
                    "arguments": { "time_sec": 0.4, "max_width": 320 }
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

        // 2. Call MCP remove_silences -> replaces single clip with 2 tight speech clips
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
        assert_eq!(parsed["filters"].as_array().unwrap().len(), 20);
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
            waveform_peaks: vec![],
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
}
