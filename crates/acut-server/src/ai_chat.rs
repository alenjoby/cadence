use crate::mcp::{execute_mcp_tool, mcp_tool_definitions};
use crate::runtime::AppRuntime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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

fn summarize_tool_result(val: &Value) -> (bool, String, Option<String>) {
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
    let short = if joined.len() > 280 {
        format!("{}...", &joined[..280])
    } else {
        joined
    };
    (!is_err, short, image_b64)
}

pub async fn run_ai_chat(rt: &AppRuntime, req: AiChatRequest) -> Result<AiChatResponse, String> {
    let provider = req.provider.trim().to_ascii_lowercase();
    if req.model.trim().is_empty() {
        return Err("Model name is required.".into());
    }
    if provider != "ollama" && provider != "custom" && req.api_key.trim().is_empty() {
        return Err(format!("API key is required for provider '{}'.", provider));
    }

    match provider.as_str() {
        "gemini" => run_gemini_chat(rt, req).await,
        "anthropic" | "claude" => run_anthropic_chat(rt, req).await,
        "openai" | "openrouter" | "ollama" | "custom" | "openai_compatible" => {
            run_openai_compatible_chat(rt, req).await
        }
        other => Err(format!("Unsupported AI provider: {}", other)),
    }
}

async fn run_openai_compatible_chat(
    rt: &AppRuntime,
    req: AiChatRequest,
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
    for m in &req.messages {
        messages.push(json!({ "role": m.role, "content": m.content }));
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())?;

    let mut tool_events = Vec::new();

    for _round in 0..8 {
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

        let body = json!({
            "model": req.model.trim(),
            "messages": messages,
            "tools": tools,
            "tool_choice": "auto"
        });

        let resp = builder.json(&body).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let data: Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid JSON response from model API: {}", e))?;

        if !status.is_success() {
            let err_msg = data
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| data.to_string());
            return Err(format!("API error ({}): {}", status.as_u16(), err_msg));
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
            return Ok(AiChatResponse { reply, tool_events });
        }

        messages.push(msg);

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

            let result = execute_mcp_tool(rt, name, args).await;
            let (ok, summary, _img) = summarize_tool_result(&result);
            tool_events.push(AiToolEvent {
                tool: name.to_string(),
                ok,
                summary: summary.clone(),
            });

            messages.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": serde_json::to_string(&result).unwrap_or(summary)
            }));
        }
    }

    Ok(AiChatResponse {
        reply: "Completed requested edits.".to_string(),
        tool_events,
    })
}

async fn run_gemini_chat(rt: &AppRuntime, req: AiChatRequest) -> Result<AiChatResponse, String> {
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

    for _round in 0..8 {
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
        for fc in fn_calls {
            let name = fc.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
            let result = execute_mcp_tool(rt, name, args).await;
            let (ok, summary, maybe_img) = summarize_tool_result(&result);

            tool_events.push(AiToolEvent {
                tool: name.to_string(),
                ok,
                summary: summary.clone(),
            });

            response_parts.push(json!({
                "functionResponse": {
                    "name": name,
                    "response": { "ok": ok, "output": summary }
                }
            }));
            if let Some(b64) = maybe_img {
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

async fn run_anthropic_chat(rt: &AppRuntime, req: AiChatRequest) -> Result<AiChatResponse, String> {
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

    for _round in 0..8 {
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

            let result = execute_mcp_tool(rt, name, input).await;
            let (ok, summary, maybe_img) = summarize_tool_result(&result);
            tool_events.push(AiToolEvent {
                tool: name.to_string(),
                ok,
                summary: summary.clone(),
            });

            let mut inner: Vec<Value> = vec![json!({ "type": "text", "text": summary })];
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
