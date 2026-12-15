#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use acut_core::{ffmpeg_versions, Actor, Command};
use acut_server::{start_server, AppRuntime, EngineEvent, StateEnvelope, DEFAULT_PORT};
use serde::Serialize;
use tauri::{Emitter, Manager, State};

struct ManagedState {
    runtime: AppRuntime,
    port: u16,
}

#[derive(Debug, Serialize)]
struct AiConnectionInfo {
    http_endpoint: String,
    mcp_http_endpoint: String,
    ws_endpoint: String,
    mcp_binary_hint: String,
    ffmpeg_version: Option<String>,
    ffprobe_version: Option<String>,
    claude_mcp_config: serde_json::Value,
}

#[tauri::command]
fn get_server_base(state: State<'_, ManagedState>) -> String {
    format!("http://127.0.0.1:{}", state.port)
}

#[tauri::command]
fn get_snapshot(state: State<'_, ManagedState>) -> StateEnvelope {
    state.runtime.snapshot()
}

#[tauri::command]
async fn dispatch_human_command(
    state: State<'_, ManagedState>,
    command: Command,
) -> Result<StateEnvelope, String> {
    state
        .runtime
        .dispatch(Actor::Human, command)
        .map_err(|e| e.to_string())?;
    Ok(state.runtime.snapshot())
}

#[tauri::command]
async fn import_media_paths(
    state: State<'_, ManagedState>,
    paths: Vec<String>,
    add_to_timeline: bool,
) -> Result<StateEnvelope, String> {
    for path in paths {
        state
            .runtime
            .import_media_file(Actor::Human, path, add_to_timeline, None)
            .await?;
    }
    Ok(state.runtime.snapshot())
}

#[tauri::command]
fn save_project_file(state: State<'_, ManagedState>, path: String) -> Result<(), String> {
    state.runtime.save_project(&path)
}

#[tauri::command]
async fn load_project_file(state: State<'_, ManagedState>, path: String) -> Result<StateEnvelope, String> {
    state.runtime.load_project(Actor::Human, &path)
}

#[tauri::command]
async fn get_ai_connection_info(state: State<'_, ManagedState>) -> Result<AiConnectionInfo, String> {
    let port = state.port;
    let (ffmpeg_version, ffprobe_version) = tokio::task::spawn_blocking(ffmpeg_versions)
        .await
        .unwrap_or((None, None));
    let mcp_exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("acut-mcp.exe")))
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "acut-mcp".to_string());

    let http_endpoint = format!("http://127.0.0.1:{}", port);
    let mcp_http_endpoint = format!("http://127.0.0.1:{}/mcp", port);
    let ws_endpoint = format!("ws://127.0.0.1:{}/ws", port);

    let claude_mcp_config = serde_json::json!({
        "mcpServers": {
            "cadence": {
                "command": mcp_exe,
                "env": {
                    "ACUT_SERVER_URL": mcp_http_endpoint
                }
            }
        }
    });

    Ok(AiConnectionInfo {
        http_endpoint,
        mcp_http_endpoint,
        ws_endpoint,
        mcp_binary_hint: mcp_exe,
        ffmpeg_version,
        ffprobe_version,
        claude_mcp_config,
    })
}

fn main() {
    let proxy_dir = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Cadence")
        .join("media_cache");
    let runtime = AppRuntime::new(proxy_dir);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let rt_for_server = runtime.clone();
            let rt_for_events = runtime.clone();
            let app_handle = app.handle().clone();

            let bound_port = tauri::async_runtime::block_on(async move {
                start_server(rt_for_server, DEFAULT_PORT)
                    .await
                    .map(|addr| addr.port())
                    .map_err(|err| {
                        std::io::Error::new(
                            err.kind(),
                            format!(
                                "Cadence MCP server could not bind to 127.0.0.1:{}: {}",
                                DEFAULT_PORT, err
                            ),
                        )
                    })
            })?;

            tauri::async_runtime::spawn(async move {
                let mut rx = rt_for_events.subscribe();
                while let Ok(evt) = rx.recv().await {
                    match evt {
                        EngineEvent::StateChanged {
                            actor,
                            summary,
                            envelope,
                        } => {
                            let _ = app_handle.emit(
                                "acut://state-changed",
                                serde_json::json!({
                                    "actor": actor,
                                    "summary": summary,
                                    "envelope": envelope
                                }),
                            );
                        }
                        EngineEvent::ProxyReady {
                            asset_id,
                            proxy_path,
                        } => {
                            let _ = app_handle.emit(
                                "acut://proxy-ready",
                                serde_json::json!({
                                    "asset_id": asset_id,
                                    "proxy_path": proxy_path
                                }),
                            );
                        }
                        EngineEvent::CaptureFrameRequest {
                            request_id,
                            time_sec,
                            max_width,
                        } => {
                            let _ = app_handle.emit(
                                "acut://capture-frame-request",
                                serde_json::json!({
                                    "request_id": request_id,
                                    "time_sec": time_sec,
                                    "max_width": max_width
                                }),
                            );
                        }
                        EngineEvent::ExportProjectRequest {
                            request_id,
                            output_path,
                            width,
                            height,
                            fps,
                            crf,
                        } => {
                            let _ = app_handle.emit(
                                "acut://export-project-request",
                                serde_json::json!({
                                    "request_id": request_id,
                                    "output_path": output_path,
                                    "width": width,
                                    "height": height,
                                    "fps": fps,
                                    "crf": crf
                                }),
                            );
                        }
                        EngineEvent::AiProgress {
                            phase,
                            message,
                            tool,
                            ok,
                            target_sec,
                            target_clip_id,
                        } => {
                            let _ = app_handle.emit(
                                "acut://ai-progress",
                                serde_json::json!({
                                    "phase": phase,
                                    "message": message,
                                    "tool": tool,
                                    "ok": ok,
                                    "target_sec": target_sec,
                                    "target_clip_id": target_clip_id
                                }),
                            );
                        }
                    }
                }
            });

            app.manage(ManagedState {
                runtime,
                port: bound_port,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_server_base,
            get_snapshot,
            dispatch_human_command,
            import_media_paths,
            save_project_file,
            load_project_file,
            get_ai_connection_info
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cadence");
}
