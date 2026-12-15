import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AiConnectionInfo,
  BuiltinSfxInfo,
  FinishExportResponse,
  StartExportRequest,
  StartExportResponse,
  StateEnvelope,
} from "./types";

export let HTTP_BASE = "http://127.0.0.1:47890";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function initServerBase(): Promise<string> {
  if (!isTauriRuntime()) return HTTP_BASE;
  try {
    const base = await invoke<string>("get_server_base");
    if (base && base.startsWith("http")) {
      HTTP_BASE = base;
    }
  } catch {
    // Keep default base URL if invoked before setup
  }
  return HTTP_BASE;
}

export function mediaUrl(assetId: string, variant: "proxy" | "source" = "proxy"): string {
  return `${HTTP_BASE}/media/${encodeURIComponent(assetId)}?variant=${variant}`;
}

export function thumbUrl(assetId: string, cacheKey?: string | null): string {
  const base = `${HTTP_BASE}/thumb/${encodeURIComponent(assetId)}`;
  return cacheKey ? `${base}?v=${encodeURIComponent(cacheKey)}` : base;
}

export interface AiChatApiMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiToolEvent {
  tool: string;
  ok: boolean;
  summary: string;
}

export interface AiUsageStats {
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  total_tokens: number;
}

export interface AiChatApiResponse {
  reply: string;
  tool_events: AiToolEvent[];
  usage?: AiUsageStats;
}

export async function sendAiChat(req: {
  provider: string;
  api_key: string;
  model: string;
  base_url?: string;
  messages: AiChatApiMessage[];
}): Promise<AiChatApiResponse> {
  const resp = await fetch(`${HTTP_BASE}/api/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "AI request failed");
  }
  return resp.json();
}

export async function fetchCubeLutText(path: string): Promise<string> {
  const resp = await fetch(`${HTTP_BASE}/api/lut?path=${encodeURIComponent(path)}`);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Failed to load .cube LUT");
  }
  return resp.text();
}

export async function fetchSystemFonts(): Promise<string[]> {
  try {
    const resp = await fetch(`${HTTP_BASE}/api/fonts`);
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data?.fonts) ? data.fonts : [];
  } catch {
    return [];
  }
}

export async function fetchBuiltinSfx(): Promise<BuiltinSfxInfo[]> {
  try {
    const resp = await fetch(`${HTTP_BASE}/api/sfx`);
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data?.sfx) ? data.sfx : [];
  } catch {
    return [];
  }
}

export async function addBuiltinSfxToTimeline(req: {
  sfx_id: string;
  start_sec: number;
  track_id?: string;
  volume?: number;
}): Promise<StateEnvelope> {
  const resp = await fetch(`${HTTP_BASE}/api/sfx/add`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req, actor: { type: "human" } }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Failed to add SFX");
  }
  return fetchSnapshot();
}

export async function autoDuckMusicSmart(
  musicClipId: string,
  duckGain = 0.25,
): Promise<{ duck_regions_count: number }> {
  const resp = await fetch(`${HTTP_BASE}/api/smart/auto_duck`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      music_clip_id: musicClipId,
      duck_gain: duckGain,
      noise_db: -35,
      actor: { type: "human" },
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Auto-duck failed");
  }
  return resp.json();
}

export async function fetchSnapshot(): Promise<StateEnvelope> {
  if (isTauriRuntime()) {
    return invoke<StateEnvelope>("get_snapshot");
  }
  const resp = await fetch(`${HTTP_BASE}/api/state`);
  return resp.json();
}

export async function dispatchHumanCommand(command: Record<string, unknown>): Promise<StateEnvelope> {
  if (isTauriRuntime()) {
    return invoke<StateEnvelope>("dispatch_human_command", { command });
  }
  const resp = await fetch(`${HTTP_BASE}/api/dispatch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actor: { type: "human" }, command }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Command failed");
  }
  return fetchSnapshot();
}

export async function pickAndImportMedia(): Promise<StateEnvelope | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: true,
    filters: [
      {
        name: "Media Files",
        extensions: [
          "mp4",
          "mov",
          "mkv",
          "webm",
          "avi",
          "jpg",
          "jpeg",
          "png",
          "webp",
          "mp3",
          "wav",
          "m4a",
          "aac",
        ],
      },
    ],
  });
  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  if (paths.length === 0) return null;
  return invoke<StateEnvelope>("import_media_paths", { paths, addToTimeline: true });
}

export async function pickLutFilePath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    filters: [{ name: "3D LUT (.cube)", extensions: ["cube"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return selected;
}

export async function pickSaveMp4Path(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const chosen = await save({
    defaultPath: defaultName.endsWith(".mp4") ? defaultName : `${defaultName}.mp4`,
    filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
  });
  return chosen ?? null;
}

export async function startExport(req: StartExportRequest): Promise<StartExportResponse> {
  const resp = await fetch(`${HTTP_BASE}/api/export/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Failed to start export");
  }
  return resp.json();
}

export async function sendExportFrame(jobId: string, rgba: Uint8Array): Promise<void> {
  const resp = await fetch(`${HTTP_BASE}/api/export/frame/${encodeURIComponent(jobId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: rgba as unknown as BodyInit,
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Failed to encode frame");
  }
}

export async function finishExport(jobId: string): Promise<FinishExportResponse> {
  const resp = await fetch(`${HTTP_BASE}/api/export/finish/${encodeURIComponent(jobId)}`, {
    method: "POST",
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Failed to finalize export");
  }
  return resp.json();
}

export async function cancelExport(jobId: string): Promise<void> {
  await fetch(`${HTTP_BASE}/api/export/cancel/${encodeURIComponent(jobId)}`, {
    method: "POST",
  }).catch(() => {});
}

export async function fetchAiConnectionInfo(): Promise<AiConnectionInfo | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AiConnectionInfo>("get_ai_connection_info");
}

export interface CaptureFrameRequestEvent {
  request_id: string;
  time_sec: number;
  max_width: number;
}

export interface ExportProjectRequestEvent {
  request_id: string;
  output_path: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
}

export interface AiProgressEvent {
  phase: "thinking" | "tool_start" | "tool_done" | "done" | "error";
  message: string;
  tool?: string | null;
  ok?: boolean | null;
  target_sec?: number | null;
  target_clip_id?: string | null;
}

export interface SilenceAnalysisResult {
  silences: { start_sec: number; end_sec: number; duration_sec: number }[];
  speech_segments: { start_sec: number; end_sec: number }[];
  total_silence_sec: number;
}

export interface SceneAnalysisResult {
  cuts: number[];
  threshold: number;
}

export interface BeatAnalysisResult {
  beats: number[];
  estimated_bpm: number | null;
  count: number;
}

export interface FrameScopes {
  avg_luma: number;
  hi_clip_pct: number;
  sh_crush_pct: number;
}

export async function replyFrameCapture(
  requestId: string,
  base64Jpeg: string | null,
  error?: string,
  scopes?: FrameScopes,
): Promise<void> {
  await fetch(`${HTTP_BASE}/api/inspect_frame/reply/${encodeURIComponent(requestId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      base64_jpeg: base64Jpeg,
      error: error ?? null,
      scopes: scopes ?? null,
    }),
  }).catch(() => {});
}

export async function replyRemoteExport(
  requestId: string,
  done: FinishExportResponse | null,
  error?: string,
): Promise<void> {
  await fetch(`${HTTP_BASE}/api/export_remote/reply/${encodeURIComponent(requestId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      done,
      error: error ?? null,
    }),
  }).catch(() => {});
}

export async function removeSilencesSmart(
  clipId: string,
  noiseDb = -35,
  minDurationSec = 0.45,
): Promise<{ analysis: SilenceAnalysisResult }> {
  const resp = await fetch(`${HTTP_BASE}/api/smart/remove_silences`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clip_id: clipId,
      actor: { type: "human" },
      noise_db: noiseDb,
      min_duration_sec: minDurationSec,
      pad_sec: 0.06,
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Silence removal failed");
  }
  return resp.json();
}

export async function detectScenesSmart(
  clipId: string,
  threshold = 0.32,
): Promise<SceneAnalysisResult> {
  const resp = await fetch(`${HTTP_BASE}/api/analyze/scenes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clip_id: clipId, threshold }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Scene detection failed");
  }
  return resp.json();
}

export async function detectBeatsSmart(
  clipId: string,
  minIntervalSec = 0.24,
  sensitivity = 0.65,
): Promise<BeatAnalysisResult> {
  const resp = await fetch(`${HTTP_BASE}/api/analyze/beats`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clip_id: clipId,
      min_interval_sec: minIntervalSec,
      sensitivity,
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error(err.error || "Beat detection failed");
  }
  return resp.json();
}

export async function saveProjectWithDialog(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const path = await save({
    defaultPath: defaultName.endsWith(".cadence") ? defaultName : `${defaultName}.cadence`,
    filters: [{ name: "Cadence Project", extensions: ["cadence", "json"] }],
  });
  if (!path) return null;
  await invoke("save_project_file", { path });
  return path;
}

export async function openProjectWithDialog(): Promise<StateEnvelope | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    filters: [{ name: "Cadence Project", extensions: ["cadence", "json"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<StateEnvelope>("load_project_file", { path: selected });
}

export function subscribeLiveState(
  onUpdate: (envelope: StateEnvelope) => void,
  onCaptureFrame?: (req: CaptureFrameRequestEvent) => void,
  onAiProgress?: (ev: AiProgressEvent) => void,
  onExportProject?: (req: ExportProjectRequestEvent) => void,
): () => void {
  if (isTauriRuntime()) {
    let unlistenState: (() => void) | null = null;
    let unlistenCapture: (() => void) | null = null;
    let unlistenAi: (() => void) | null = null;
    let unlistenExport: (() => void) | null = null;

    listen<{ envelope: StateEnvelope }>("acut://state-changed", (event) => {
      if (event.payload?.envelope) {
        onUpdate(event.payload.envelope);
      }
    }).then((fn) => {
      unlistenState = fn;
    });

    if (onCaptureFrame) {
      listen<CaptureFrameRequestEvent>("acut://capture-frame-request", (event) => {
        if (event.payload?.request_id) {
          onCaptureFrame(event.payload);
        }
      }).then((fn) => {
        unlistenCapture = fn;
      });
    }

    if (onAiProgress) {
      listen<AiProgressEvent>("acut://ai-progress", (event) => {
        if (event.payload?.phase) {
          onAiProgress(event.payload);
        }
      }).then((fn) => {
        unlistenAi = fn;
      });
    }

    if (onExportProject) {
      listen<ExportProjectRequestEvent>("acut://export-project-request", (event) => {
        if (event.payload?.request_id) {
          onExportProject(event.payload);
        }
      }).then((fn) => {
        unlistenExport = fn;
      });
    }

    return () => {
      unlistenState?.();
      unlistenCapture?.();
      unlistenAi?.();
      unlistenExport?.();
    };
  }

  const wsUrl = `${HTTP_BASE.replace(/^http/, "ws")}/ws`;
  const ws = new WebSocket(wsUrl);
  ws.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      if (parsed?.envelope) {
        onUpdate(parsed.envelope);
      } else if (parsed?.event === "capture_frame_request" && onCaptureFrame) {
        onCaptureFrame(parsed);
      } else if (parsed?.event === "ai_progress" && onAiProgress) {
        onAiProgress(parsed);
      } else if (parsed?.event === "export_project_request" && onExportProject) {
        onExportProject(parsed);
      }
    } catch {
      // Ignore malformed frames
    }
  };
  return () => ws.close();
}
