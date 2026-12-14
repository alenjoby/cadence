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

#[derive(Debug, Clone, Serialize)]
pub struct AiChatResponse {
    pub reply: String,
    pub tool_events: Vec<AiToolEvent>,
}

fn build_system_prompt(rt: &AppRuntime) -> String {
    let snap = rt.snapshot();
    let st = &snap.state;
    let clip_brief: Vec<String> = st
        .clips
        .iter()
        .take(30)
        .map(|c| {
            format!(
                "- id={} track={} name='{}' start={:.2}s dur={:.2}s",
                c.id, c.track_id, c.name, c.start_sec, c.duration_sec
            )
        })
        .collect();
    let asset_brief: Vec<String> = st
        .assets
        .iter()
        .take(20)
        .map(|a| {
            format!(
                "- id={} name='{}' kind={:?} dur={:.1}s {}x{}",
                a.id, a.name, a.kind, a.duration_sec, a.width, a.height
            )
        })
        .collect();

    format!(
        "You are Cadence AI, a fast precision video co-editor embedded directly inside the Cadence desktop editor.\n\
         You edit the live project directly using tools. Prefer concise, concrete edits and summarize what you changed.\n\
         When making multiple edits at once, you can call multiple tools or dispatch_batch.\n\
         Valid creative tools: list_creative_catalog, apply_filter_preset, add_adjustment_mask, update_adjustment_mask, set_clip_color.\n\
         Key transitions: crossfade, whip_pan_left, whip_pan_right, flash_white, light_leak_sweep, luma_fade, cross_zoom, spin_blur, glitch_displace, burn, cube_spin.\n\
         Key effects: camera_shake, letterbox, anamorphic_flare, light_leaks, orton_glow, tilt_shift, film_weave, bloom, halation, radial_blur, motion_blur, grain, vhs, rgb_glitch, color_isolation, duotone.\n\
         Key filters: builtin:kodak_portra, builtin:cinestill_800t, builtin:teal_orange, builtin:kodak_2383, builtin:bleach_bypass, builtin:moody_matte, builtin:golden_hour, builtin:noir_contrast.\n\
         Current project: '{}' ({}x{} @ {:.0}fps, playhead={:.2}s, total_duration={:.2}s)\n\
         Assets ({}):\n{}\n\
         Clips ({}):\n{}",
        st.name,
        st.settings.width,
        st.settings.height,
        st.settings.fps,
        st.playhead_sec,
        st.total_duration_sec(),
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

/// Curated tool schemas safe for OpenAI / Gemini / Anthropic tool calling (avoids recursive JSONSchema quirks).
fn chat_tool_specs() -> Vec<Value> {
    let all = mcp_tool_definitions();
    let Some(arr) = all.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter(|t| {
            let name = t.get("name").and_then(|v| v.as_str()).unwrap_or("");
            // Exclude raw schemars dispatch_command from strict provider schemas (providers dislike deep $defs)
            name != "dispatch_command"
        })
        .cloned()
        .collect()
}

pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    match s.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => format!("{}...", &s[..byte_idx]),
        None => s.to_string(),
    }
}

fn extract_tool_target(rt: &AppRuntime, args: &Value) -> (Option<f64>, Option<String>) {
    let clip_id = args
        .get("clip_id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let explicit_sec = args
        .get("at_sec")
        .or_else(|| args.get("time_sec"))
        .or_else(|| args.get("start_sec"))
        .or_else(|| args.get("sec"))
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
    // Strip dense 240-float waveform arrays if get_project_state was called so TPM stays tiny
    let cleaned = if joined.contains("\"waveform_peaks\"") {
        if let Ok(mut parsed) = serde_json::from_str::<Value>(&joined) {
            if let Some(assets) = parsed.pointer_mut("/project/assets").and_then(|v| v.as_array_mut()) {
                for a in assets {
                    if let Some(obj) = a.as_object_mut() {
                        obj.remove("waveform_peaks");
                    }
                }
            }
            serde_json::to_string(&parsed).unwrap_or(joined)
        } else {
            joined
        }
    } else {
        joined
    };
    let model_text = truncate_chars(&cleaned, 4500);
    let ui_summary = truncate_chars(&cleaned, 260);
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
            msg["content"] = json!(
                "inspect_frame captured a JPEG frame, but this model only accepts text messages. Continue editing using the timeline metadata."
            );
            changed = true;
        }
    }
    changed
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

    let mut messages: Vec<Value> = vec![json!({
        "role": "system",
        "content": build_system_prompt(rt)
    })];
    let start_msg = req.messages.len().saturating_sub(8);
    for m in &req.messages[start_msg..] {
        messages.push(json!({ "role": m.role, "content": m.content }));
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_events = Vec::new();

    for round in 0..8 {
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
        let mut builder = client
            .post(&endpoint)
            .header("Content-Type", "application/json");
        if !req.api_key.trim().is_empty() {
            builder = builder.header("Authorization", format!("Bearer {}", req.api_key.trim()));
        }
        if req.provider.eq_ignore_ascii_case("openrouter") {
            builder = builder
                .header("HTTP-Referer", "https://github.com/alenjoby/cadence")
                .header("X-Title", "Cadence Video Editor");
        }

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
        let _ = builder;
        let data = resp_data.ok_or_else(|| "Model API request failed.".to_string())?;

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
            return Ok(AiChatResponse { reply, tool_events });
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
                "text": "Captured viewport frame(s) from inspect_frame:"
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
                "content": "inspect_frame captured the viewport frame, but this text-only model cannot view images. Proceed using the timeline state and tool results."
            }));
        }
    }

    Ok(AiChatResponse {
        reply: "Completed requested edits.".to_string(),
        tool_events,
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

    let mut contents: Vec<Value> = req
        .messages
        .iter()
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
    let system_prompt = build_system_prompt(rt);

    for round in 0..8 {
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
            // Gemini v1beta only accepts "user" and "model" roles; append vision frames in the same user turn
            response_parts.push(json!({
                "text": "Captured viewport frame(s) from inspect_frame:"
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
    let tools: Vec<Value> = chat_tool_specs()
        .into_iter()
        .map(|t| {
            json!({
                "name": t["name"],
                "description": t["description"],
                "input_schema": t["inputSchema"]
            })
        })
        .collect();

    let mut messages: Vec<Value> = req
        .messages
        .iter()
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_events = Vec::new();
    let system_prompt = build_system_prompt(rt);

    for round in 0..8 {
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
            "system": system_prompt,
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
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_chars_handles_multibyte_utf8_safely() {
        let mut s = "a".repeat(279);
        s.push('\u{1F3AC}'); // 4-byte character crossing byte 280
        s.push_str(" extra text");
        let truncated = truncate_chars(&s, 280);
        assert!(truncated.ends_with("..."));
        assert_eq!(truncated.chars().count(), 283);
    }
}
