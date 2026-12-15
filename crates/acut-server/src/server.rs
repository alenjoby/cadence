use crate::ai_chat::{run_ai_chat, AiChatRequest};
use crate::export::StartExportRequest;
use crate::mcp::{handle_mcp_request, JsonRpcRequest};
use crate::runtime::AppRuntime;
use acut_core::{ffmpeg_versions, Actor, Command, ProjectState};
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use schemars::schema_for;
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

pub const DEFAULT_PORT: u16 = 47890;
const MAX_RANGE_CHUNK_BYTES: u64 = 4 * 1024 * 1024; // 4 MiB per open-ended range chunk
const MAX_LUT_FILE_BYTES: u64 = 16 * 1024 * 1024; // 16 MiB max .cube LUT file

#[derive(Debug, Deserialize)]
struct DispatchRequest {
    #[serde(default = "default_ai_actor")]
    actor: Actor,
    command: Command,
}

fn default_ai_actor() -> Actor {
    Actor::Ai {
        client: Some("http".to_string()),
    }
}

#[derive(Debug, Deserialize)]
struct ImportRequest {
    path: String,
    #[serde(default = "default_ai_actor")]
    actor: Actor,
    #[serde(default = "default_true")]
    add_to_timeline: bool,
    #[serde(default)]
    track_id: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
struct MediaQuery {
    #[serde(default)]
    variant: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LutQuery {
    path: String,
}

#[derive(Debug, Deserialize)]
struct InspectFrameRequest {
    time_sec: f64,
    #[serde(default = "default_inspect_width")]
    max_width: u32,
}

fn default_inspect_width() -> u32 {
    960
}

#[derive(Debug, Deserialize)]
struct InspectFrameReply {
    #[serde(default)]
    base64_jpeg: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    scopes: Option<crate::runtime::FrameScopes>,
}

#[derive(Debug, Deserialize)]
struct RemoteExportReply {
    #[serde(default)]
    done: Option<crate::export::FinishExportResponse>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AddSfxRequest {
    sfx_id: String,
    #[serde(default)]
    start_sec: f64,
    #[serde(default)]
    track_id: Option<String>,
    #[serde(default)]
    volume: Option<f64>,
    #[serde(default = "default_human_actor")]
    actor: Actor,
}

#[derive(Debug, Deserialize)]
struct AutoDuckRequest {
    music_clip_id: String,
    #[serde(default)]
    speech_clip_id: Option<String>,
    #[serde(default = "default_duck_gain")]
    duck_gain: f64,
    #[serde(default = "default_noise_db")]
    noise_db: f64,
    #[serde(default = "default_human_actor")]
    actor: Actor,
}

fn default_duck_gain() -> f64 {
    0.25
}

#[derive(Debug, Deserialize)]
struct AnalyzeSilencesRequest {
    #[serde(default)]
    asset_id: Option<String>,
    #[serde(default)]
    clip_id: Option<String>,
    #[serde(default = "default_noise_db")]
    noise_db: f64,
    #[serde(default = "default_min_silence")]
    min_duration_sec: f64,
}

fn default_noise_db() -> f64 {
    -35.0
}
fn default_min_silence() -> f64 {
    0.45
}

#[derive(Debug, Deserialize)]
struct RemoveSilencesRequest {
    clip_id: String,
    #[serde(default = "default_human_actor")]
    actor: Actor,
    #[serde(default = "default_noise_db")]
    noise_db: f64,
    #[serde(default = "default_min_silence")]
    min_duration_sec: f64,
    #[serde(default = "default_pad_sec")]
    pad_sec: f64,
}

fn default_human_actor() -> Actor {
    Actor::Human
}
fn default_pad_sec() -> f64 {
    0.06
}

#[derive(Debug, Deserialize)]
struct AnalyzeScenesRequest {
    #[serde(default)]
    asset_id: Option<String>,
    #[serde(default)]
    clip_id: Option<String>,
    #[serde(default = "default_scene_thresh")]
    threshold: f64,
}

fn default_scene_thresh() -> f64 {
    0.32
}

#[derive(Debug, Deserialize)]
struct AnalyzeBeatsRequest {
    #[serde(default)]
    asset_id: Option<String>,
    #[serde(default)]
    clip_id: Option<String>,
    #[serde(default = "default_beat_gap")]
    min_interval_sec: f64,
    #[serde(default = "default_beat_sens")]
    sensitivity: f64,
}

fn default_beat_gap() -> f64 {
    0.24
}
fn default_beat_sens() -> f64 {
    0.65
}

#[derive(Debug, Deserialize)]
struct ProjectPathRequest {
    path: String,
}

fn is_allowed_local_origin(origin: &HeaderValue, _req: &axum::http::request::Parts) -> bool {
    let Ok(s) = origin.to_str() else {
        return false;
    };
    s == "tauri://localhost"
        || s == "http://tauri.localhost"
        || s == "https://tauri.localhost"
        || s == "http://localhost"
        || s == "http://127.0.0.1"
        || s.starts_with("http://localhost:")
        || s.starts_with("http://127.0.0.1:")
        || s.starts_with("tauri://")
}

pub fn build_router(runtime: AppRuntime) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(is_allowed_local_origin))
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers([
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::CONTENT_LENGTH,
            header::CONTENT_TYPE,
        ]);

    let frame_route = Router::new()
        .route("/api/export/frame/{job_id}", post(export_frame_handler))
        .route(
            "/api/inspect_frame/reply/{request_id}",
            post(inspect_frame_reply_handler),
        )
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024));

    Router::new()
        .route("/health", get(health_handler))
        .route("/api/state", get(state_handler))
        .route("/api/schema", get(schema_handler))
        .route("/api/dispatch", post(dispatch_handler))
        .route("/api/import", post(import_handler))
        .route("/api/lut", get(lut_handler))
        .route("/api/fonts", get(list_fonts_handler))
        .route("/api/sfx", get(list_sfx_handler))
        .route("/api/sfx/add", post(add_sfx_handler))
        .route("/api/inspect_frame", post(inspect_frame_handler))
        .route("/api/analyze/silences", post(analyze_silences_handler))
        .route("/api/analyze/scenes", post(analyze_scenes_handler))
        .route("/api/analyze/beats", post(analyze_beats_handler))
        .route("/api/smart/remove_silences", post(remove_silences_handler))
        .route("/api/smart/auto_duck", post(auto_duck_handler))
        .route("/api/project/save", post(save_project_handler))
        .route("/api/project/load", post(load_project_handler))
        .route("/api/ai/chat", post(ai_chat_handler))
        .route("/api/export/start", post(export_start_handler))
        .route("/api/export/finish/{job_id}", post(export_finish_handler))
        .route("/api/export/cancel/{job_id}", post(export_cancel_handler))
        .route(
            "/api/export_remote/reply/{request_id}",
            post(remote_export_reply_handler),
        )
        .route("/media/{asset_id}", get(media_handler))
        .route("/thumb/{asset_id}", get(thumb_handler))
        .route("/mcp", post(mcp_handler))
        .route("/ws", get(ws_handler))
        .merge(frame_route)
        .layer(cors)
        .with_state(runtime)
}

pub async fn start_server(runtime: AppRuntime, port: u16) -> Result<SocketAddr, std::io::Error> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let bound_addr = listener.local_addr()?;
    let router = build_router(runtime);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok(bound_addr)
}

async fn health_handler(State(rt): State<AppRuntime>) -> Json<Value> {
    let env = rt.snapshot();
    let (ffmpeg, ffprobe) = tokio::task::spawn_blocking(ffmpeg_versions)
        .await
        .unwrap_or((None, None));
    Json(json!({
        "status": "ok",
        "app": "cadence",
        "version": env!("CARGO_PKG_VERSION"),
        "project_name": env.state.name,
        "revision": env.state.revision,
        "clips": env.state.clips.len(),
        "assets": env.state.assets.len(),
        "ffmpeg": ffmpeg,
        "ffprobe": ffprobe
    }))
}

async fn state_handler(State(rt): State<AppRuntime>) -> Json<Value> {
    Json(serde_json::to_value(rt.snapshot()).unwrap_or_else(|_| json!({})))
}

fn enumerate_system_fonts() -> Vec<String> {
    use std::collections::BTreeSet;
    let mut set = BTreeSet::new();
    for base in [
        "IBM Plex Sans",
        "IBM Plex Mono",
        "Inter",
        "Georgia",
        "Segoe UI",
        "Arial",
        "Impact",
    ] {
        set.insert(base.to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let keys = [
            r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
            r"HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
        ];
        for key in keys {
            if let Ok(out) = std::process::Command::new("reg").args(["query", key]).output() {
                if out.status.success() {
                    let txt = String::from_utf8_lossy(&out.stdout);
                    for line in txt.lines() {
                        let trimmed = line.trim();
                        let Some(idx) = trimmed.find("REG_SZ") else {
                            continue;
                        };
                        let raw_name = trimmed[..idx].trim();
                        if raw_name.is_empty() {
                            continue;
                        }
                        let mut clean = raw_name
                            .replace(" (TrueType)", "")
                            .replace(" (OpenType)", "")
                            .replace(" (All res)", "")
                            .trim()
                            .to_string();
                        for suffix in [
                            " Bold Italic",
                            " SemiBold Italic",
                            " ExtraBold Italic",
                            " ExtraLight Italic",
                            " Light Italic",
                            " Medium Italic",
                            " Black Italic",
                            " Regular",
                            " Bold",
                            " Italic",
                            " SemiBold",
                            " Semibold",
                            " Demibold",
                            " Medium",
                            " Light",
                            " ExtraLight",
                            " ExtraBold",
                            " UltraLight",
                            " Black",
                            " Thin",
                            " Heavy",
                            " Condensed",
                            " Narrow",
                        ] {
                            if let Some(stripped) = clean.strip_suffix(suffix) {
                                clean = stripped.trim().to_string();
                            }
                        }
                        for part in clean.split('&') {
                            let p = part.trim();
                            if p.len() >= 2 && !p.starts_with('@') {
                                set.insert(p.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    set.into_iter().collect()
}

async fn list_fonts_handler() -> Json<Value> {
    static FONT_CACHE: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    let fonts = FONT_CACHE.get_or_init(enumerate_system_fonts);
    Json(json!({ "fonts": fonts }))
}

async fn schema_handler() -> Json<Value> {
    Json(json!({
        "command": schema_for!(Command),
        "project_state": schema_for!(ProjectState)
    }))
}

async fn dispatch_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<DispatchRequest>,
) -> impl IntoResponse {
    match rt.dispatch(req.actor, req.command) {
        Ok(res) => (StatusCode::OK, Json(serde_json::to_value(res).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn import_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<ImportRequest>,
) -> impl IntoResponse {
    match rt
        .import_media_file(req.actor, req.path, req.add_to_timeline, req.track_id)
        .await
    {
        Ok((asset, res)) => (
            StatusCode::OK,
            Json(json!({
                "asset": asset,
                "result": res
            })),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

fn mime_for_path(path: &std::path::Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "aac" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}

fn parse_byte_range(range_header: &str, file_len: u64) -> Option<(u64, u64)> {
    if file_len == 0 {
        return None;
    }
    let spec = range_header.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_str, end_str) = first.split_once('-')?;

    if start_str.is_empty() {
        let suffix: u64 = end_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_len.saturating_sub(suffix);
        let end = file_len - 1;
        return Some((start, end));
    }

    let start: u64 = start_str.parse().ok()?;
    if start >= file_len {
        return None;
    }

    let end = if end_str.is_empty() {
        (start + MAX_RANGE_CHUNK_BYTES - 1).min(file_len - 1)
    } else {
        let parsed_end: u64 = end_str.parse().ok()?;
        parsed_end.min(file_len - 1)
    };

    if end < start {
        return None;
    }
    Some((start, end))
}

async fn media_handler(
    State(rt): State<AppRuntime>,
    Path(asset_id): Path<String>,
    Query(query): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    let snap = rt.snapshot();
    let Some(asset) = snap.state.asset_by_id(&asset_id) else {
        return (StatusCode::NOT_FOUND, "asset not found").into_response();
    };

    let prefer_proxy = match query.variant.as_deref() {
        Some("source") => false,
        Some("proxy") => true,
        _ => asset.proxy_ready,
    };

    let chosen_path = if prefer_proxy {
        asset
            .proxy_path
            .as_deref()
            .filter(|p| std::path::Path::new(p).exists())
            .unwrap_or(&asset.path)
    } else {
        &asset.path
    };

    let file_path = PathBuf::from(chosen_path);
    let mut file = match tokio::fs::File::open(&file_path).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::NOT_FOUND, "media file missing on disk").into_response(),
    };

    let file_len = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "stat failed").into_response(),
    };

    let mime = mime_for_path(&file_path);

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_byte_range(range_val, file_len) else {
            let mut resp = Response::new(Body::empty());
            *resp.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            resp.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes */{}", file_len)).unwrap(),
            );
            return resp;
        };

        let chunk_len = end - start + 1;
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, "seek failed").into_response();
        }
        let stream = ReaderStream::with_capacity(file.take(chunk_len), 64 * 1024);

        let mut resp = Response::new(Body::from_stream(stream));
        *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
        let h = resp.headers_mut();
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
        h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        h.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {}-{}/{}", start, end, file_len)).unwrap(),
        );
        h.insert(
            header::CONTENT_LENGTH,
            HeaderValue::from_str(&chunk_len.to_string()).unwrap(),
        );
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return resp;
    }

    // Stream full response in 64KB chunks without loading multi-GB files into RAM
    let stream = ReaderStream::with_capacity(file, 64 * 1024);
    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = StatusCode::OK;
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&file_len.to_string()).unwrap(),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

async fn lut_handler(Query(query): Query<LutQuery>) -> impl IntoResponse {
    let path = PathBuf::from(&query.path);
    let is_cube = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("cube"))
        .unwrap_or(false);
    if !is_cube {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "only .cube 3D LUT files are supported" })),
        )
            .into_response();
    }
    let meta = match tokio::fs::metadata(&path).await {
        Ok(m) => m,
        Err(_) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "LUT file not found" })),
            )
                .into_response()
        }
    };
    if meta.len() > MAX_LUT_FILE_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({ "error": "LUT file exceeds 16MB limit" })),
        )
            .into_response();
    }
    match tokio::fs::read_to_string(&path).await {
        Ok(contents) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            contents,
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

async fn export_start_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<StartExportRequest>,
) -> impl IntoResponse {
    let state = rt.snapshot().state;
    match rt.export_manager().start_job(&state, req) {
        Ok(resp) => (StatusCode::OK, Json(serde_json::to_value(resp).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn export_frame_handler(
    State(rt): State<AppRuntime>,
    Path(job_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let mgr = rt.export_manager().clone();
    let res = tokio::task::spawn_blocking(move || mgr.write_frame(&job_id, &body)).await;
    match res {
        Ok(Ok(frames_written)) => {
            (StatusCode::OK, Json(json!({ "frames_written": frames_written }))).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

async fn export_finish_handler(
    State(rt): State<AppRuntime>,
    Path(job_id): Path<String>,
) -> impl IntoResponse {
    let mgr = rt.export_manager().clone();
    let res = tokio::task::spawn_blocking(move || mgr.finish_job(&job_id)).await;
    match res {
        Ok(Ok(done)) => (StatusCode::OK, Json(serde_json::to_value(done).unwrap())).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

async fn export_cancel_handler(
    State(rt): State<AppRuntime>,
    Path(job_id): Path<String>,
) -> impl IntoResponse {
    rt.export_manager().cancel_job(&job_id);
    (StatusCode::OK, Json(json!({ "cancelled": true }))).into_response()
}

async fn inspect_frame_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<InspectFrameRequest>,
) -> impl IntoResponse {
    match rt.inspect_frame(req.time_sec, req.max_width).await {
        Ok(frame) => (StatusCode::OK, Json(serde_json::to_value(frame).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn inspect_frame_reply_handler(
    State(rt): State<AppRuntime>,
    Path(request_id): Path<String>,
    Json(reply): Json<InspectFrameReply>,
) -> impl IntoResponse {
    let res = match (reply.base64_jpeg, reply.error) {
        (Some(b64), _) if !b64.is_empty() => Ok((b64, reply.scopes)),
        (_, Some(err)) => Err(err),
        _ => Err("empty frame capture reply".to_string()),
    };
    let resolved = rt.complete_frame_capture(&request_id, res);
    (StatusCode::OK, Json(json!({ "resolved": resolved }))).into_response()
}

async fn remote_export_reply_handler(
    State(rt): State<AppRuntime>,
    Path(request_id): Path<String>,
    Json(reply): Json<RemoteExportReply>,
) -> impl IntoResponse {
    let res = match (reply.done, reply.error) {
        (Some(d), _) => Ok(d),
        (_, Some(e)) => Err(e),
        _ => Err("empty remote export reply".to_string()),
    };
    let resolved = rt.complete_remote_export(&request_id, res);
    (StatusCode::OK, Json(json!({ "resolved": resolved }))).into_response()
}

async fn list_sfx_handler() -> impl IntoResponse {
    (
        StatusCode::OK,
        Json(json!({ "sfx": crate::sfx::BUILTIN_SFX_CATALOG })),
    )
        .into_response()
}

async fn add_sfx_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<AddSfxRequest>,
) -> impl IntoResponse {
    match rt
        .add_builtin_sfx(
            req.actor,
            &req.sfx_id,
            req.start_sec,
            req.track_id,
            req.volume,
        )
        .await
    {
        Ok((asset, res)) => (
            StatusCode::OK,
            Json(json!({ "asset": asset, "result": res })),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn auto_duck_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<AutoDuckRequest>,
) -> impl IntoResponse {
    match rt
        .auto_duck_music(
            req.actor,
            &req.music_clip_id,
            req.speech_clip_id.as_deref(),
            req.duck_gain,
            req.noise_db,
        )
        .await
    {
        Ok((regions, res)) => (
            StatusCode::OK,
            Json(json!({ "duck_regions_count": regions, "result": res })),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn analyze_silences_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<AnalyzeSilencesRequest>,
) -> impl IntoResponse {
    match rt
        .analyze_silences(
            req.asset_id.as_deref(),
            req.clip_id.as_deref(),
            req.noise_db,
            req.min_duration_sec,
        )
        .await
    {
        Ok(res) => (StatusCode::OK, Json(serde_json::to_value(res).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn remove_silences_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<RemoveSilencesRequest>,
) -> impl IntoResponse {
    match rt
        .remove_silences_from_clip(
            req.actor,
            &req.clip_id,
            req.noise_db,
            req.min_duration_sec,
            req.pad_sec,
        )
        .await
    {
        Ok((analysis, res)) => (
            StatusCode::OK,
            Json(json!({ "analysis": analysis, "result": res })),
        )
            .into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn analyze_scenes_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<AnalyzeScenesRequest>,
) -> impl IntoResponse {
    match rt
        .analyze_scenes(req.asset_id.as_deref(), req.clip_id.as_deref(), req.threshold)
        .await
    {
        Ok(res) => (StatusCode::OK, Json(serde_json::to_value(res).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn analyze_beats_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<AnalyzeBeatsRequest>,
) -> impl IntoResponse {
    match rt
        .analyze_beats(
            req.asset_id.as_deref(),
            req.clip_id.as_deref(),
            req.min_interval_sec,
            req.sensitivity,
        )
        .await
    {
        Ok(res) => (StatusCode::OK, Json(serde_json::to_value(res).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn save_project_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<ProjectPathRequest>,
) -> impl IntoResponse {
    match rt.save_project(&req.path) {
        Ok(()) => (StatusCode::OK, Json(json!({ "saved": req.path }))).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn load_project_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<ProjectPathRequest>,
) -> impl IntoResponse {
    match rt.load_project(Actor::Human, &req.path) {
        Ok(env) => (StatusCode::OK, Json(serde_json::to_value(env).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn ai_chat_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<AiChatRequest>,
) -> impl IntoResponse {
    match run_ai_chat(&rt, req).await {
        Ok(resp) => (StatusCode::OK, Json(serde_json::to_value(resp).unwrap())).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn thumb_handler(
    State(rt): State<AppRuntime>,
    Path(asset_id): Path<String>,
) -> Response {
    let snap = rt.snapshot();
    let Some(asset) = snap.state.asset_by_id(&asset_id) else {
        return (StatusCode::NOT_FOUND, "asset not found").into_response();
    };
    let thumb_path = if asset.kind == acut_core::MediaKind::Image {
        Some(asset.path.as_str())
    } else {
        asset.thumbnail_path.as_deref()
    };
    let Some(p) = thumb_path else {
        return (StatusCode::NOT_FOUND, "thumbnail not ready").into_response();
    };
    match tokio::fs::read(p).await {
        Ok(bytes) => {
            let mime = mime_for_path(std::path::Path::new(p));
            let mut resp = Response::new(Body::from(bytes));
            *resp.status_mut() = StatusCode::OK;
            resp.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=3600"),
            );
            resp
        }
        Err(_) => (StatusCode::NOT_FOUND, "thumbnail file missing").into_response(),
    }
}

async fn mcp_handler(
    State(rt): State<AppRuntime>,
    Json(req): Json<JsonRpcRequest>,
) -> impl IntoResponse {
    match handle_mcp_request(&rt, req).await {
        Some(resp) => (StatusCode::OK, Json(resp)).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

async fn ws_handler(ws: WebSocketUpgrade, State(rt): State<AppRuntime>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_connection(socket, rt))
}

async fn handle_ws_connection(mut socket: WebSocket, rt: AppRuntime) {
    if let Ok(initial) = serde_json::to_string(&json!({
        "event": "snapshot",
        "envelope": rt.snapshot()
    })) {
        if socket.send(Message::Text(initial.into())).await.is_err() {
            return;
        }
    }

    let mut rx = rt.subscribe();
    loop {
        tokio::select! {
            evt = rx.recv() => {
                match evt {
                    Ok(engine_event) => {
                        if let Ok(txt) = serde_json::to_string(&engine_event) {
                            if socket.send(Message::Text(txt.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use acut_core::{MediaAsset, MediaKind};
    use uuid::Uuid;

    #[tokio::test]
    async fn media_endpoint_supports_http_206_byte_ranges() {
        let tmp = std::env::temp_dir().join(format!("cadence_media_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let sample = tmp.join("sample.mp4");
        let payload: Vec<u8> = (0..1024u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&sample, &payload).unwrap();

        let rt = AppRuntime::new(tmp.clone());
        rt.dispatch(
            Actor::Human,
            Command::RegisterAsset {
                asset: MediaAsset {
                    id: "asset_test".into(),
                    path: sample.to_string_lossy().to_string(),
                    name: "sample.mp4".into(),
                    kind: MediaKind::Video,
                    duration_sec: 2.0,
                    width: 640,
                    height: 360,
                    fps: 30.0,
                    has_audio: false,
                    video_codec: Some("h264".into()),
                    audio_codec: None,
                    thumbnail_path: None,
                    proxy_path: None,
                    proxy_ready: false,
                    waveform_peaks: vec![],
                    beat_times: vec![],
                },
            },
        )
        .unwrap();

        let addr = start_server(rt, 0).await.unwrap();
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://{}/media/asset_test?variant=source", addr))
            .header("Range", "bytes=100-199")
            .send()
            .await
            .unwrap();

        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers().get("content-range").unwrap().to_str().unwrap(),
            "bytes 100-199/1024"
        );
        let bytes = resp.bytes().await.unwrap();
        assert_eq!(bytes.len(), 100);
        assert_eq!(&bytes[..], &payload[100..200]);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
