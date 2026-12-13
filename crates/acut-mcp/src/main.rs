use acut_server::{handle_mcp_request, AppRuntime, JsonRpcRequest, JsonRpcResponse, DEFAULT_PORT};
use tokio::io::{self, AsyncBufReadExt, AsyncWriteExt, BufReader};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let configured_server_url = std::env::var("ACUT_SERVER_URL").ok();
    let server_url = configured_server_url
        .clone()
        .unwrap_or_else(|| format!("http://127.0.0.1:{}/mcp", DEFAULT_PORT));
    let live_server_required = configured_server_url.is_some();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()?;

    // Fallback in-process headless runtime when the desktop GUI is not open
    let fallback_proxy_dir = std::env::temp_dir().join("acut_desktop_proxies");
    let headless_runtime = AppRuntime::new(fallback_proxy_dir);

    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let req: JsonRpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                let err_resp = JsonRpcResponse::err(None, -32700, format!("parse error: {}", e));
                let out = format!("{}\n", serde_json::to_string(&err_resp)?);
                stdout.write_all(out.as_bytes()).await?;
                stdout.flush().await?;
                continue;
            }
        };

        let is_notification = req.method.starts_with("notifications/");

        // First try forwarding directly to the live running A-Cut Desktop GUI instance
        let live_response = match client.post(&server_url).json(&req).send().await {
            Ok(resp) if resp.status().is_success() => {
                if is_notification || resp.status() == reqwest::StatusCode::ACCEPTED {
                    None
                } else {
                    Some(
                        resp.json::<JsonRpcResponse>()
                            .await
                            .unwrap_or_else(|err| {
                                JsonRpcResponse::err(
                                    req.id.clone(),
                                    -32001,
                                    format!("Cadence MCP returned invalid JSON-RPC: {}", err),
                                )
                            }),
                    )
                }
            }
            Err(err) if live_server_required => {
                Some(JsonRpcResponse::err(
                    req.id.clone(),
                    -32001,
                    format!("Cadence live MCP endpoint unavailable at {}: {}", server_url, err),
                ))
            }
            Ok(resp) => {
                if live_server_required {
                    Some(JsonRpcResponse::err(
                        req.id.clone(),
                        -32001,
                        format!("Cadence MCP endpoint returned HTTP {}", resp.status()),
                    ))
                } else {
                    handle_mcp_request(&headless_runtime, req).await
                }
            }
            Err(_) => {
                // No explicit server was configured: execute cleanly against headless runtime.
                handle_mcp_request(&headless_runtime, req).await
            }
        };

        if let Some(resp) = live_response {
            let out = format!("{}\n", serde_json::to_string(&resp)?);
            stdout.write_all(out.as_bytes()).await?;
            stdout.flush().await?;
        }
    }

    Ok(())
}
