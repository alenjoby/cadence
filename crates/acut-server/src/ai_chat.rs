use crate::mcp::{execute_mcp_tool_as, mcp_tool_definitions};
use crate::runtime::AppRuntime;
use acut_core::Actor;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChatMessage {
    pub role: String, // "user" | "assistant"
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AiChatRequest {
    pub provider: String, // "gemini" | "openai" | "anthropic" | "openrouter" | "ollama" | "custom"
    #[serde(default)]
    pub api_key: String,
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    pub messages: Vec<ChatMessage>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiToolEvent {
    pub tool: String,
    pub ok: bool,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AiUsageStats {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub cached_tokens: u64,
    pub total_tokens: u64,
}

impl AiUsageStats {
    fn add_counts(&mut self, prompt: u64, completion: u64, cached: u64, total: u64) {
        self.prompt_tokens = self.prompt_tokens.saturating_add(prompt);
        self.completion_tokens = self.completion_tokens.saturating_add(completion);
        self.cached_tokens = self.cached_tokens.saturating_add(cached);
        let eff_total = if total > 0 { total } else { prompt + completion };
        self.total_tokens = self.total_tokens.saturating_add(eff_total);
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AiChatResponse {
    pub reply: String,
    pub tool_events: Vec<AiToolEvent>,
    pub usage: AiUsageStats,
}

const STATIC_SYSTEM_PROMPT: &str = "\
You are Cadence AI, a professional film colorist and precision video co-editor inside Cadence Desktop.
Use the 5 consolidated tools to edit the live timeline with full human parity:
- inspect(what): summary|clip|catalog|log|frame|storyboard|silences|scenes|beats (call storyboard first to see the full 3x3 arc before splitting; frame returns avg_luma/hi_clip_pct/sh_crush_pct scopes; catalog lists effects, transitions, filters, masks, sfx, title_templates)
- timeline(ops:[...]): batch ops in 1 undoable step: add_media, add_text(content,subtitle,template_id), add_effect, add_adjustment(Master Adjustment Layer on upper track!), add_sfx(sfx_id:whoosh_fast|whoosh_deep|sub_drop|cinematic_riser|bass_impact|shutter_flash|analog_pop|glitch_hit), auto_duck(clip_id=music), move, trim, split, delete, duplicate, remove_silences, add_track, track_state(muted/locked), set_playhead, set_zoom, select_clip, project_settings, undo, redo, undo_ai
- style(clip_id|edits:[...]): patch transform(x/y normalized -1..1 where 0=center and +0.34=lower third, scale, rotation_deg, opacity 0..1, motion_blur 0..1), color(18 tone sliders -1..1; lift/gamma/gain [r,g,b] -0.5..0.5; luma_curve [y0..y4] 0..1; hsl 8-channel -1..1), filter({id,intensity}), audio({volume 0..2, fade_in_sec, fade_out_sec, eq_low_db/eq_mid_db/eq_high_db -15..15, muted}), speed(0.1..10, keep_duration:true locks beat sync!), speed_ramp([{time_norm:0..1,speed:0.2..6}]), transition({transition_id,duration_sec}|null), chroma_key, crop_mask, text({content,subtitle,template_id,accent_color,letter_spacing,font_family,font_size,color,animation}), effect, keyframe
- mask(action:add|update|remove, clip_id, ...): Lightroom selective masks (radial_gradient, linear_gradient, luminance_range, color_range; 0..1 top-left coords) on media clips OR adjustment layers
- media_project(action): import|remove_asset|save|load|new_project|rename|export(renders final 1:1 GPU MP4)

Cinematography & Colorist Craft Rules:
1. Never split blindly in the middle of a smooth single-take camera pan unless the user asks for cuts. Check storyboard first.
2. Protect highlights: check hi_clip_pct from inspect(what:'frame'). Never stack positive exposure + bright LUT + heavy halation on sunlit scenes. Pull highlights down (-0.35 to -0.65), keep exposure slightly restrained (-0.15 to 0.0), and use gentle film fade (0.06 to 0.16) for matte depth.
3. For moody editorial film looks (deep emerald/teal shadows, muted foliage, warm ochre focal pop, creamy sky rolloff), prefer builtin:moody_emerald, builtin:filmic_warm_matte, builtin:fuji_eterna, or builtin:moody_matte.
4. For keyframe zoom/pan, always add BOTH start (time_sec:0) and end keyframes. Fix any timeline warnings returned by tools.
5. Keep titles refined and minimal (editorial_fade or cinematic_tracking, clean lower-third or uncluttered framing; skip titles if not requested).";

fn build_dynamic_context(rt: &AppRuntime) -> String {
    let snap = rt.snapshot();
    let st = &snap.state;
    let clip_brief: Vec<String> = st
        .clips
        .iter()
        .take(36)
        .map(|c| {
            format!(
                "- id={} tr={} '{}' {:.2}s+{:.2}s",
                c.id, c.track_id, c.name, c.start_sec, c.duration_sec
            )
        })
        .collect();
    let asset_brief: Vec<String> = st
        .assets
        .iter()
        .take(24)
        .map(|a| {
            format!(
                "- id={} '{}' {:?} {:.1}s {}x{}",
                a.id, a.name, a.kind, a.duration_sec, a.width, a.height
            )
        })
        .collect();

    format!(
        "Project '{}' ({}x{} @ {:.0}fps, playhead={:.2}s, dur={:.2}s{})\nAssets ({}):\n{}\nClips ({}):\n{}",
        st.name,
        st.settings.width,
        st.settings.height,
        st.settings.fps,
        st.playhead_sec,
        st.total_duration_sec(),
        st.selected_clip_id
            .as_deref()
            .map(|id| format!(", sel={}", id))
            .unwrap_or_default(),
        st.assets.len(),
        if asset_brief.is_empty() {
            "  (none)".to_string()
        } else {
            asset_brief.join("\n")
        },
        st.clips.len(),
        if clip_brief.is_empty() {
            "  (none)".to_string()
        } else {
            clip_brief.join("\n")
        }
    )
}

fn chat_tool_specs() -> Vec<Value> {
    mcp_tool_definitions()
        .as_array()
        .cloned()
        .unwrap_or_default()
}

pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    match s.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => format!("{}...", &s[..byte_idx]),
        None => s.to_string(),
    }
}

fn extract_tool_target(rt: &AppRuntime, args: &Value) -> (Option<f64>, Option<String>) {
    let mut clip_id = args
        .get("clip_id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if clip_id.is_none() {
        clip_id = args
            .pointer("/ops/0/clip_id")
            .or_else(|| args.pointer("/edits/0/clip_id"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
    }
    let explicit_sec = args
        .get("at_sec")
        .or_else(|| args.get("time_sec"))
        .or_else(|| args.get("start_sec"))
        .or_else(|| args.get("sec"))
        .or_else(|| args.pointer("/ops/0/at_sec"))
        .or_else(|| args.pointer("/ops/0/start_sec"))
        .or_else(|| args.pointer("/ops/0/sec"))
        .and_then(|v| v.as_f64());

    let sec = explicit_sec.or_else(|| {
        let cid = clip_id.as_deref()?;
        rt.snapshot()
            .state
            .clip_by_id(cid)
            .map(|c| c.start_sec + c.duration_sec * 0.5)
    });
    (sec, clip_id)
}

async fn run_tool_with_progress(
    rt: &AppRuntime,
    turn_actor: Actor,
    name: &str,
    args: Value,
) -> (bool, String, String, Option<String>) {
    let (target_sec, target_clip_id) = extract_tool_target(rt, &args);
    rt.emit_ai_progress(
        "tool_start",
        format!("Running {}...", name),
        Some(name),
        None,
        target_sec,
        target_clip_id.as_deref(),
    );
    let result = execute_mcp_tool_as(rt, turn_actor, name, args).await;
    let (ok, model_text, ui_summary, maybe_img) = summarize_tool_result(&result);
    rt.emit_ai_progress(
        "tool_done",
        if ui_summary.is_empty() {
            format!("Finished {}", name)
        } else {
            ui_summary.clone()
        },
        Some(name),
        Some(ok),
        target_sec,
        target_clip_id.as_deref(),
    );
    (ok, model_text, ui_summary, maybe_img)
}

fn summarize_tool_result(val: &Value) -> (bool, String, String, Option<String>) {
    let is_err = val.get("isError").and_then(|v| v.as_bool()).unwrap_or(false);
    let mut text_parts = Vec::new();
    let mut image_b64 = None;
    if let Some(items) = val.get("content").and_then(|v| v.as_array()) {
        for item in items {
            match item.get("type").and_then(|v| v.as_str()) {
                Some("text") => {
                    if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                        text_parts.push(t.to_string());
                    }
                }
                Some("image") => {
                    if let Some(d) = item.get("data").and_then(|v| v.as_str()) {
                        image_b64 = Some(d.to_string());
                    }
                }
                _ => {}
            }
        }
    }
    let joined = text_parts.join("\n");
    let model_text = truncate_chars(&joined, 3800);
    let ui_summary = truncate_chars(&joined, 240);
    (!is_err, model_text, ui_summary, image_b64)
}

pub async fn run_ai_chat(rt: &AppRuntime, req: AiChatRequest) -> Result<AiChatResponse, String> {
    let provider = req.provider.trim().to_ascii_lowercase();
    if req.model.trim().is_empty() {
        return Err("Model name is required.".into());
    }
    if provider != "ollama" && provider != "custom" && req.api_key.trim().is_empty() {
        return Err(format!("API key is required for provider '{}'.", provider));
    }

    let turn_actor = Actor::Ai {
        client: Some(format!("ai_turn:{}", Uuid::new_v4().simple())),
    };

    let res = match provider.as_str() {
        "gemini" => run_gemini_chat(rt, req, turn_actor).await,
        "anthropic" | "claude" => run_anthropic_chat(rt, req, turn_actor).await,
        "openai" | "openrouter" | "ollama" | "custom" | "openai_compatible" => {
            run_openai_compatible_chat(rt, req, turn_actor).await
        }
        other => Err(format!("Unsupported AI provider: {}", other)),
    };
    match &res {
        Ok(_) => rt.emit_ai_progress("done", "Done", None, Some(true), None, None),
        Err(e) => rt.emit_ai_progress("error", e.clone(), None, Some(false), None, None),
    }
    res
}

fn supports_openai_vision(provider: &str, base_url: &str, model: &str) -> bool {
    if provider.eq_ignore_ascii_case("ollama") {
        return false;
    }
    let m = model.to_ascii_lowercase();
    if base_url.to_ascii_lowercase().contains("groq.com") {
        return m.contains("vision") || m.contains("scout") || m.contains("maverick");
    }
    true
}

fn flatten_image_messages_to_text(messages: &mut [Value]) -> bool {
    let mut changed = false;
    for msg in messages.iter_mut() {
        if msg.get("content").map(|c| c.is_array()).unwrap_or(false) {
            msg["content"] = json!("[inspected viewport frame omitted]");
            changed = true;
        }
    }
    changed
}

/// Evicts stale base64 images and compacts old tool outputs from earlier rounds
/// so multi-step edits stay minimal without losing recent context.
fn compact_openai_history(messages: &mut [Value], keep_tail: usize) {
    let cutoff = messages.len().saturating_sub(keep_tail);
    for msg in messages.iter_mut().take(cutoff) {
        let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
        if role == "tool" {
            if let Some(txt) = msg.get("content").and_then(|v| v.as_str()) {
                if txt.chars().count() > 180 {
                    msg["content"] = json!(truncate_chars(txt, 140));
                }
            }
        } else if msg.get("content").map(|c| c.is_array()).unwrap_or(false) {
            msg["content"] = json!("[prior viewport frame already inspected]");
        }
    }
}

fn compact_gemini_history(contents: &mut [Value], keep_tail: usize) {
    let cutoff = contents.len().saturating_sub(keep_tail);
    for msg in contents.iter_mut().take(cutoff) {
        let Some(parts) = msg.get_mut("parts").and_then(|v| v.as_array_mut()) else {
            continue;
        };
        for p in parts.iter_mut() {
            if p.get("inlineData").is_some() {
                *p = json!({ "text": "[prior viewport frame already inspected]" });
            } else if let Some(out) = p.pointer_mut("/functionResponse/response/output") {
                if let Some(s) = out.as_str() {
                    if s.chars().count() > 180 {
                        *out = json!(truncate_chars(s, 140));
                    }
                }
            }
        }
    }
}

fn compact_anthropic_history(messages: &mut [Value], keep_tail: usize) {
    let cutoff = messages.len().saturating_sub(keep_tail);
    for msg in messages.iter_mut().take(cutoff) {
        let Some(blocks) = msg.get_mut("content").and_then(|v| v.as_array_mut()) else {
            continue;
        };
        for b in blocks.iter_mut() {
            if b.get("type").and_then(|v| v.as_str()) == Some("tool_result") {
                if let Some(inner) = b.get_mut("content").and_then(|v| v.as_array_mut()) {
                    for ib in inner.iter_mut() {
                        match ib.get("type").and_then(|v| v.as_str()) {
                            Some("image") => {
                                *ib = json!({ "type": "text", "text": "[prior frame inspected]" });
                            }
                            Some("text") => {
                                if let Some(s) = ib.get("text").and_then(|v| v.as_str()) {
                                    if s.chars().count() > 180 {
                                        ib["text"] = json!(truncate_chars(s, 140));
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }
}

fn bounded_recent_history(msgs: &[ChatMessage], max_turns: usize) -> Vec<ChatMessage> {
    let start = msgs.len().saturating_sub(max_turns);
    msgs[start..]
        .iter()
        .enumerate()
        .map(|(idx, m)| {
            let is_recent = idx + 2 >= msgs.len().saturating_sub(start);
            let content = if is_recent || m.content.chars().count() <= 450 {
                m.content.clone()
            } else {
                truncate_chars(&m.content, 400)
            };
            ChatMessage {
                role: m.role.clone(),
                content,
            }
        })
        .collect()
}

fn parse_retry_delay_secs(err_msg: &str) -> Option<f64> {
    let lower = err_msg.to_ascii_lowercase();
    let idx = lower.find("try again in ")?;
    let rest = &lower[idx + "try again in ".len()..];
    let num_str: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    num_str.parse::<f64>().ok().map(|s| s.clamp(1.0, 25.0))
}

async fn run_openai_compatible_chat(
    rt: &AppRuntime,
    req: AiChatRequest,
    turn_actor: Actor,
) -> Result<AiChatResponse, String> {
    let base = match req.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => custom.trim_end_matches('/').to_string(),
        None => match req.provider.to_ascii_lowercase().as_str() {
            "openrouter" => "https://openrouter.ai/api/v1".to_string(),
            "ollama" => "http://127.0.0.1:11434/v1".to_string(),
            _ => "https://api.openai.com/v1".to_string(),
        },
    };
    let endpoint = format!("{}/chat/completions", base);

    let tools: Vec<Value> = chat_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": t["description"],
                    "parameters": t["inputSchema"]
                }
            })
        })
        .collect();

    let system_prompt = format!("{}\n\n{}", STATIC_SYSTEM_PROMPT, build_dynamic_context(rt));
    let mut messages: Vec<Value> = vec![json!({
        "role": "system",
        "content": system_prompt
    })];
    for m in bounded_recent_history(&req.messages, 6) {
        messages.push(json!({ "role": m.role, "content": m.content }));
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_events = Vec::new();
    let mut usage = AiUsageStats::default();

    for round in 0..8 {
        if round > 0 {
            compact_openai_history(&mut messages, 3);
        }
        rt.emit_ai_progress(
            "thinking",
            if round == 0 {
                "Thinking...".to_string()
            } else {
                format!("Reviewing edits (step {})...", round + 1)
            },
            None,
            None,
            None,
            None,
        );

        let mut resp_data: Option<Value> = None;
        for attempt in 0..3 {
            let mut b = client
                .post(&endpoint)
                .header("Content-Type", "application/json");
            if !req.api_key.trim().is_empty() {
                b = b.header("Authorization", format!("Bearer {}", req.api_key.trim()));
            }
            if req.provider.eq_ignore_ascii_case("openrouter") {
                b = b
                    .header("HTTP-Referer", "https://github.com/alenjoby/cadence")
                    .header("X-Title", "Cadence Video Editor");
            }
            let body = json!({
                "model": req.model.trim(),
                "messages": messages,
                "tools": tools,
                "tool_choice": "auto"
            });

            let resp = b.json(&body).send().await.map_err(|e| e.to_string())?;
            let status = resp.status();
            let parsed: Value = resp
                .json()
                .await
                .map_err(|e| format!("Invalid JSON response from model API: {}", e))?;

            if status.is_success() {
                resp_data = Some(parsed);
                break;
            }
            let err_msg = parsed
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| parsed.to_string());
            let lower_err = err_msg.to_ascii_lowercase();
            if attempt < 2
                && status.as_u16() == 400
                && (lower_err.contains("must be a string") || lower_err.contains("image"))
                && flatten_image_messages_to_text(&mut messages)
            {
                continue;
            }
            if attempt < 2 && status.as_u16() == 429 {
                if let Some(wait_s) = parse_retry_delay_secs(&err_msg) {
                    rt.emit_ai_progress(
                        "thinking",
                        format!("Rate limit pause ({:.0}s)...", wait_s.ceil()),
                        None,
                        None,
                        None,
                        None,
                    );
                    tokio::time::sleep(std::time::Duration::from_millis((wait_s * 1000.0) as u64 + 350)).await;
                    continue;
                }
            }
            return Err(format!("API error ({}): {}", status.as_u16(), err_msg));
        }
        let data = resp_data.ok_or_else(|| "Model API request failed.".to_string())?;

        if let Some(u) = data.get("usage") {
            let p = u.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let c = u.get("completion_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let cached = u
                .pointer("/prompt_tokens_details/cached_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let tot = u.get("total_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            usage.add_counts(p, c, cached, tot);
        }

        let Some(msg) = data.pointer("/choices/0/message").cloned() else {
            return Err("Model API returned no choices.".into());
        };

        let tool_calls = msg
            .get("tool_calls")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if tool_calls.is_empty() {
            let reply = msg
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("Done.")
                .to_string();
            return Ok(AiChatResponse {
                reply,
                tool_events,
                usage,
            });
        }

        messages.push(msg);

        let mut pending_images: Vec<String> = Vec::new();
        for tc in tool_calls {
            let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_0");
            let name = tc
                .pointer("/function/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args_str = tc
                .pointer("/function/arguments")
                .and_then(|v| v.as_str())
                .unwrap_or("{}");
            let args: Value = serde_json::from_str(args_str).unwrap_or_else(|_| json!({}));

            let (ok, model_text, ui_summary, maybe_img) =
                run_tool_with_progress(rt, turn_actor.clone(), name, args).await;
            tool_events.push(AiToolEvent {
                tool: name.to_string(),
                ok,
                summary: ui_summary,
            });
            if let Some(b64) = maybe_img {
                pending_images.push(b64);
            }

            messages.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": if model_text.is_empty() {
                    if ok { "ok".to_string() } else { "error".to_string() }
                } else {
                    model_text
                }
            }));
        }

        if !pending_images.is_empty() && supports_openai_vision(&req.provider, &base, &req.model) {
            let mut img_content: Vec<Value> = vec![json!({
                "type": "text",
                "text": "Captured viewport frame:"
            })];
            for b64 in pending_images {
                img_content.push(json!({
                    "type": "image_url",
                    "image_url": { "url": format!("data:image/jpeg;base64,{}", b64) }
                }));
            }
            messages.push(json!({
                "role": "user",
                "content": img_content
            }));
        } else if !pending_images.is_empty() {
            messages.push(json!({
                "role": "user",
                "content": "inspect frame captured, but this model is text-only. Proceed using project state."
            }));
        }
    }

    Ok(AiChatResponse {
        reply: "Completed requested edits.".to_string(),
        tool_events,
        usage,
    })
}

async fn run_gemini_chat(
    rt: &AppRuntime,
    req: AiChatRequest,
    turn_actor: Actor,
) -> Result<AiChatResponse, String> {
    let endpoint = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        req.model.trim(),
        req.api_key.trim()
    );

    let decls: Vec<Value> = chat_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "name": t["name"],
                "description": t["description"],
                "parameters": sanitize_gemini_schema(&t["inputSchema"])
            })
        })
        .collect();

    let mut contents: Vec<Value> = bounded_recent_history(&req.messages, 6)
        .into_iter()
        .map(|m| {
            let role = if m.role == "assistant" { "model" } else { "user" };
            json!({ "role": role, "parts": [{ "text": m.content }] })
        })
        .collect();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_events = Vec::new();
    let mut usage = AiUsageStats::default();
    let system_prompt = format!("{}\n\n{}", STATIC_SYSTEM_PROMPT, build_dynamic_context(rt));

    for round in 0..8 {
        if round > 0 {
            compact_gemini_history(&mut contents, 2);
        }
        rt.emit_ai_progress(
            "thinking",
            if round == 0 {
                "Thinking...".to_string()
            } else {
                format!("Reviewing edits (step {})...", round + 1)
            },
            None,
            None,
            None,
            None,
        );
        let body = json!({
            "system_instruction": { "parts": [{ "text": system_prompt }] },
            "contents": contents,
            "tools": [{ "function_declarations": decls }]
        });

        let resp = client
            .post(&endpoint)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Gemini JSON response: {}", e))?;

        if !status.is_success() {
            let err_msg = data
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| data.to_string());
            return Err(format!("Gemini API error ({}): {}", status.as_u16(), err_msg));
        }

        if let Some(u) = data.get("usageMetadata") {
            let p = u.get("promptTokenCount").and_then(|v| v.as_u64()).unwrap_or(0);
            let c = u
                .get("candidatesTokenCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let cached = u
                .get("cachedContentTokenCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let tot = u.get("totalTokenCount").and_then(|v| v.as_u64()).unwrap_or(0);
            usage.add_counts(p, c, cached, tot);
        }

        let Some(model_content) = data.pointer("/candidates/0/content").cloned() else {
            return Err("Gemini returned no candidate content.".into());
        };
        let parts = model_content
            .get("parts")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let fn_calls: Vec<Value> = parts
            .iter()
            .filter_map(|p| p.get("functionCall").cloned())
            .collect();

        if fn_calls.is_empty() {
            let reply = parts
                .iter()
                .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join("\n");
            return Ok(AiChatResponse {
                reply: if reply.is_empty() { "Done.".into() } else { reply },
                tool_events,
                usage,
            });
        }

        contents.push(model_content);

        let mut response_parts: Vec<Value> = Vec::new();
        let mut captured_images: Vec<String> = Vec::new();
        for fc in fn_calls {
            let name = fc.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
            let (ok, model_text, ui_summary, maybe_img) =
                run_tool_with_progress(rt, turn_actor.clone(), name, args).await;

            tool_events.push(AiToolEvent {
                tool: name.to_string(),
                ok,
                summary: ui_summary,
            });

            response_parts.push(json!({
                "functionResponse": {
                    "name": name,
                    "response": { "ok": ok, "output": model_text }
                }
            }));
            if let Some(b64) = maybe_img {
                captured_images.push(b64);
            }
        }

        if !captured_images.is_empty() {
            response_parts.push(json!({
                "text": "Captured viewport frame:"
            }));
            for b64 in captured_images {
                response_parts.push(json!({
                    "inlineData": {
                        "mimeType": "image/jpeg",
                        "data": b64
                    }
                }));
            }
        }
        contents.push(json!({ "role": "user", "parts": response_parts }));
    }

    Ok(AiChatResponse {
        reply: "Completed requested edits.".to_string(),
        tool_events,
        usage,
    })
}

fn sanitize_gemini_schema(schema: &Value) -> Value {
    match schema {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                if k == "additionalProperties" || k == "$schema" {
                    continue;
                }
                out.insert(k.clone(), sanitize_gemini_schema(v));
            }
            if out.get("type").and_then(|v| v.as_str()) == Some("object")
                && out.get("properties").and_then(|v| v.as_object()).map(|m| m.is_empty()).unwrap_or(false)
            {
                out.remove("properties");
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(sanitize_gemini_schema).collect()),
        other => other.clone(),
    }
}

async fn run_anthropic_chat(
    rt: &AppRuntime,
    req: AiChatRequest,
    turn_actor: Actor,
) -> Result<AiChatResponse, String> {
    let endpoint = "https://api.anthropic.com/v1/messages";
    let mut tools: Vec<Value> = chat_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "name": t["name"],
                "description": t["description"],
                "input_schema": t["inputSchema"]
            })
        })
        .collect();
    if let Some(last) = tools.last_mut() {
        last["cache_control"] = json!({ "type": "ephemeral" });
    }

    let mut messages: Vec<Value> = bounded_recent_history(&req.messages, 6)
        .into_iter()
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_events = Vec::new();
    let mut usage = AiUsageStats::default();
    let dynamic_ctx = build_dynamic_context(rt);
    let system_blocks = json!([
        {
            "type": "text",
            "text": STATIC_SYSTEM_PROMPT,
            "cache_control": { "type": "ephemeral" }
        },
        {
            "type": "text",
            "text": dynamic_ctx
        }
    ]);

    for round in 0..8 {
        if round > 0 {
            compact_anthropic_history(&mut messages, 2);
        }
        rt.emit_ai_progress(
            "thinking",
            if round == 0 {
                "Thinking...".to_string()
            } else {
                format!("Reviewing edits (step {})...", round + 1)
            },
            None,
            None,
            None,
            None,
        );
        let body = json!({
            "model": req.model.trim(),
            "max_tokens": 2048,
            "system": system_blocks,
            "tools": tools,
            "messages": messages
        });

        let resp = client
            .post(endpoint)
            .header("x-api-key", req.api_key.trim())
            .header("anthropic-version", "2023-06-01")
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let status = resp.status();
        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid Anthropic JSON response: {}", e))?;

        if !status.is_success() {
            let err_msg = data
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| data.to_string());
            return Err(format!("Anthropic API error ({}): {}", status.as_u16(), err_msg));
        }

        if let Some(u) = data.get("usage") {
            let p = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let c = u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let cached = u
                .get("cache_read_input_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            usage.add_counts(p, c, cached, p + c);
        }

        let content_blocks = data
            .get("content")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let tool_uses: Vec<Value> = content_blocks
            .iter()
            .filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("tool_use"))
            .cloned()
            .collect();

        if tool_uses.is_empty() {
            let reply = content_blocks
                .iter()
                .filter_map(|b| b.get("text").and_then(|v| v.as_str()))
                .collect::<Vec<_>>()
                .join("\n");
            return Ok(AiChatResponse {
                reply: if reply.is_empty() { "Done.".into() } else { reply },
                tool_events,
                usage,
            });
        }

        messages.push(json!({ "role": "assistant", "content": content_blocks }));

        let mut results_blocks = Vec::new();
        for tu in tool_uses {
            let id = tu.get("id").and_then(|v| v.as_str()).unwrap_or("tool_0");
            let name = tu.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let input = tu.get("input").cloned().unwrap_or_else(|| json!({}));

            let (ok, model_text, ui_summary, maybe_img) =
                run_tool_with_progress(rt, turn_actor.clone(), name, input).await;
            tool_events.push(AiToolEvent {
                tool: name.to_string(),
                ok,
                summary: ui_summary,
            });

            let mut inner: Vec<Value> = vec![json!({ "type": "text", "text": model_text })];
            if let Some(b64) = maybe_img {
                inner.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/jpeg",
                        "data": b64
                    }
                }));
            }
            results_blocks.push(json!({
                "type": "tool_result",
                "tool_use_id": id,
                "content": inner,
                "is_error": !ok
            }));
        }

        messages.push(json!({ "role": "user", "content": results_blocks }));
    }

    Ok(AiChatResponse {
        reply: "Completed requested edits.".to_string(),
        tool_events,
        usage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_chars_handles_multibyte_utf8_safely() {
        let mut s = "a".repeat(279);
        s.push('\u{1F3AC}');
        s.push_str(" extra text");
        let truncated = truncate_chars(&s, 280);
        assert!(truncated.ends_with("..."));
        assert_eq!(truncated.chars().count(), 283);
    }

    #[test]
    fn compact_history_evicts_images_and_trims_old_outputs() {
        let long_out = "x".repeat(300);
        let mut msgs = vec![
            json!({ "role": "tool", "tool_call_id": "1", "content": long_out }),
            json!({ "role": "user", "content": [{ "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,abc" } }] }),
            json!({ "role": "assistant", "content": "working" }),
            json!({ "role": "tool", "tool_call_id": "2", "content": "recent output" }),
        ];
        compact_openai_history(&mut msgs, 2);
        assert!(msgs[0]["content"].as_str().unwrap().len() < 150);
        assert!(msgs[1]["content"].is_string());
        assert_eq!(msgs[3]["content"], "recent output");
    }

    #[test]
    fn chat_tool_specs_only_exposes_five_consolidated_tools() {
        let specs = chat_tool_specs();
        let names: Vec<&str> = specs
            .iter()
            .filter_map(|v| v.get("name").and_then(|s| s.as_str()))
            .collect();
        assert_eq!(names, vec!["inspect", "timeline", "style", "mask", "media_project"]);
    }
}
