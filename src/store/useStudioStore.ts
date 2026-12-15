import { create } from "zustand";
import {
  addBuiltinSfxToTimeline,
  autoDuckMusicSmart,
  detectBeatsSmart,
  detectScenesSmart,
  dispatchHumanCommand,
  fetchAiConnectionInfo,
  fetchSnapshot,
  initServerBase,
  openProjectWithDialog,
  pickAndImportMedia,
  removeSilencesSmart,
  saveProjectWithDialog,
  sendAiChat,
  type AiProgressEvent,
  type AiToolEvent,
  type AiUsageStats,
} from "../api";
import { playheadClock } from "../engine/playheadClock";
import type { AiConnectionInfo, Clip, MediaAsset, StateEnvelope } from "../types";

export type LeftBinTab = "media" | "filters" | "effects" | "sfx" | "titles" | "transitions";
export type InspectorMode = "inspector" | "chat" | "activity";
export type MediaInspectorTab = "transform" | "color" | "keymask" | "transition" | "audio";
export type AiProviderId = "gemini" | "openai" | "anthropic" | "openrouter" | "ollama" | "custom";

export interface AiChatConfig {
  provider: AiProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
}

export interface UiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolEvents?: AiToolEvent[];
  usage?: AiUsageStats;
  error?: boolean;
}

const AI_CFG_KEY = "cadence_ai_chat_config_v1";

function loadSavedAiConfig(): AiChatConfig {
  try {
    const raw = localStorage.getItem(AI_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        provider: parsed.provider || "gemini",
        apiKey: parsed.apiKey || "",
        model: parsed.model || "gemini-2.5-flash",
        baseUrl: parsed.baseUrl || "",
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    provider: "gemini",
    apiKey: "",
    model: "gemini-2.5-flash",
    baseUrl: "",
  };
}

interface StudioStore {
  // Core project & engine state
  envelope: StateEnvelope | null;
  aiInfo: AiConnectionInfo | null;
  localPlayhead: number;
  isPlaying: boolean;
  beatMarkers: number[];
  showBeatMarkers: boolean;
  lastBpm: number | null;
  webglError: string | null;

  // Workspace UI state
  leftBinTab: LeftBinTab;
  inspectorMode: InspectorMode;
  mediaInspectorTab: MediaInspectorTab;
  activeAdjustmentMaskId: string | null;
  showMaskOverlay: boolean;
  previewQuality: "full" | "proxy";
  showExportModal: boolean;
  showAiModal: boolean;
  showShortcutsModal: boolean;
  smartBusy: "silence" | "scenes" | "beats" | "duck" | null;
  toast: { id: number; message: string; tone: "neutral" | "success" | "error" } | null;

  // Built-in AI Chat state
  aiChatConfig: AiChatConfig;
  chatMessages: UiChatMessage[];
  chatSending: boolean;
  liveAiStatus: {
    phase: string;
    message: string;
    steps: AiToolEvent[];
    targetSec: number | null;
    targetClipId: string | null;
  } | null;

  // Setters
  setAiChatConfig: (patch: Partial<AiChatConfig>) => void;
  clearChat: () => void;
  sendChatPrompt: (prompt: string) => Promise<void>;
  setLiveAiProgress: (ev: AiProgressEvent) => void;
  removeAsset: (assetId: string) => Promise<void>;
  setEnvelope: (env: StateEnvelope) => void;
  setLocalPlayhead: (sec: number) => void;
  setIsPlaying: (playing: boolean) => void;
  togglePlaying: () => void;
  setBeatMarkers: (markers: number[], bpm?: number | null) => void;
  setShowBeatMarkers: (show: boolean) => void;
  setWebglError: (err: string | null) => void;
  setLeftBinTab: (tab: LeftBinTab) => void;
  setInspectorMode: (mode: InspectorMode) => void;
  setMediaInspectorTab: (tab: MediaInspectorTab) => void;
  setActiveAdjustmentMaskId: (id: string | null) => void;
  setShowMaskOverlay: (show: boolean) => void;
  setPreviewQuality: (q: "full" | "proxy") => void;
  patchClipOptimistic: (clipId: string, updater: (clip: Clip) => Clip) => void;
  setShowExportModal: (open: boolean) => void;
  setShowAiModal: (open: boolean) => void;
  setShowShortcutsModal: (open: boolean) => void;
  notify: (message: string, tone?: "neutral" | "success" | "error") => void;

  // Async Studio Actions
  hydrate: () => Promise<void>;
  dispatch: (command: Record<string, unknown>) => Promise<void>;
  importMedia: () => Promise<void>;
  saveProject: () => Promise<void>;
  openProject: () => Promise<void>;
  addAssetAtPlayhead: (asset: MediaAsset, trackId?: string) => Promise<void>;
  addTextPreset: (opts?: {
    content?: string;
    subtitle?: string | null;
    templateId?: string | null;
    accentColor?: string | null;
    letterSpacing?: number | null;
    animation?: string;
    fontSize?: number;
    bgColor?: string | null;
  }) => Promise<void>;
  addEffectPreset: (effectId: string, name: string, intensity?: number) => Promise<void>;
  addAdjustmentLayer: (name?: string) => Promise<void>;
  addSfxPreset: (sfxId: string, name: string) => Promise<void>;
  splitSelectedAtPlayhead: () => Promise<void>;
  setAspectPreset: (width: number, height: number) => Promise<void>;
  runRemoveSilences: (clip: Clip) => Promise<void>;
  runSplitOnScenes: (clip: Clip) => Promise<void>;
  runDetectBeats: (clip: Clip) => Promise<void>;
  runAutoDuck: (clip: Clip, duckGain?: number) => Promise<void>;
}

let toastSeq = 0;

export const useStudioStore = create<StudioStore>((set, get) => ({
  envelope: null,
  aiInfo: null,
  localPlayhead: 0,
  isPlaying: false,
  beatMarkers: [],
  showBeatMarkers: true,
  lastBpm: null,
  webglError: null,

  leftBinTab: "media",
  inspectorMode: "inspector",
  mediaInspectorTab: "transform",
  activeAdjustmentMaskId: null,
  showMaskOverlay: true,
  previewQuality: "full",
  showExportModal: false,
  showAiModal: false,
  showShortcutsModal: false,
  smartBusy: null,
  toast: null,
  aiChatConfig: loadSavedAiConfig(),
  chatMessages: [],
  chatSending: false,
  liveAiStatus: null,

  setAiChatConfig: (patch) =>
    set((s) => {
      const next = { ...s.aiChatConfig, ...patch };
      try {
        localStorage.setItem(AI_CFG_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return { aiChatConfig: next };
    }),
  clearChat: () => set({ chatMessages: [] }),
  setLiveAiProgress: (ev) =>
    set((s) => {
      if (ev.phase === "done" || ev.phase === "error") {
        return { liveAiStatus: null };
      }
      const prev = s.liveAiStatus ?? {
        phase: ev.phase,
        message: ev.message,
        steps: [],
        targetSec: null,
        targetClipId: null,
      };
      const steps = [...prev.steps];
      if (ev.phase === "tool_start" && ev.tool) {
        steps.push({ tool: ev.tool, ok: true, summary: "Running..." });
      } else if (ev.phase === "tool_done" && ev.tool) {
        const idx = steps.findIndex((st) => st.tool === ev.tool && st.summary === "Running...");
        const entry: AiToolEvent = {
          tool: ev.tool,
          ok: ev.ok ?? true,
          summary: ev.message,
        };
        if (idx >= 0) steps[idx] = entry;
        else steps.push(entry);
      }
      return {
        liveAiStatus: {
          phase: ev.phase,
          message: ev.message,
          steps,
          targetSec: ev.target_sec ?? prev.targetSec,
          targetClipId: ev.target_clip_id ?? prev.targetClipId,
        },
      };
    }),
  sendChatPrompt: async (prompt) => {
    const text = prompt.trim();
    if (!text || get().chatSending) return;
    const cfg = get().aiChatConfig;
    const userMsg: UiChatMessage = {
      id: `m_${Date.now()}_u`,
      role: "user",
      content: text,
    };
    const nextHistory = [...get().chatMessages, userMsg];
    set({
      chatMessages: nextHistory,
      chatSending: true,
      liveAiStatus: {
        phase: "thinking",
        message: "Thinking...",
        steps: [],
        targetSec: null,
        targetClipId: null,
      },
    });

    try {
      const resp = await sendAiChat({
        provider: cfg.provider,
        api_key: cfg.apiKey,
        model: cfg.model,
        base_url: cfg.baseUrl || undefined,
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
      });
      const assistantMsg: UiChatMessage = {
        id: `m_${Date.now()}_a`,
        role: "assistant",
        content: resp.reply,
        toolEvents: resp.tool_events,
        usage: resp.usage,
      };
      set((s) => ({
        chatMessages: [...s.chatMessages, assistantMsg],
        chatSending: false,
        liveAiStatus: null,
      }));
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const assistantMsg: UiChatMessage = {
        id: `m_${Date.now()}_e`,
        role: "assistant",
        content: errMsg,
        error: true,
      };
      set((s) => ({
        chatMessages: [...s.chatMessages, assistantMsg],
        chatSending: false,
        liveAiStatus: null,
      }));
    }
  },
  removeAsset: async (assetId) => {
    await get().dispatch({ command: "remove_asset", asset_id: assetId });
    get().notify("Removed media from project.", "neutral");
  },

  setEnvelope: (env) => set({ envelope: env }),
  setLocalPlayhead: (sec) => {
    const clamped = Math.max(0, sec);
    playheadClock.setTime(clamped);
    set({ localPlayhead: clamped });
  },
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  togglePlaying: () => set((s) => ({ isPlaying: !s.isPlaying })),
  setBeatMarkers: (markers, bpm) =>
    set((s) => ({
      beatMarkers: markers,
      showBeatMarkers: markers.length > 0 ? true : s.showBeatMarkers,
      lastBpm: bpm === undefined ? s.lastBpm : bpm,
    })),
  setShowBeatMarkers: (show) => set({ showBeatMarkers: show }),
  setWebglError: (err) => set({ webglError: err }),
  setLeftBinTab: (tab) => set({ leftBinTab: tab }),
  setInspectorMode: (mode) => set({ inspectorMode: mode }),
  setMediaInspectorTab: (tab) => set({ mediaInspectorTab: tab }),
  setActiveAdjustmentMaskId: (id) => set({ activeAdjustmentMaskId: id }),
  setShowMaskOverlay: (show) => set({ showMaskOverlay: show }),
  setPreviewQuality: (q) => set({ previewQuality: q }),
  patchClipOptimistic: (clipId, updater) =>
    set((s) => {
      if (!s.envelope) return {};
      const nextClips = s.envelope.state.clips.map((c) => (c.id === clipId ? updater(c) : c));
      return {
        envelope: {
          ...s.envelope,
          state: {
            ...s.envelope.state,
            clips: nextClips,
          },
        },
      };
    }),
  setShowExportModal: (open) => set({ showExportModal: open }),
  setShowAiModal: (open) => set({ showAiModal: open }),
  setShowShortcutsModal: (open) => set({ showShortcutsModal: open }),

  notify: (message, tone = "neutral") => {
    const id = ++toastSeq;
    set({ toast: { id, message, tone } });
    window.setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 3200);
  },

  hydrate: async () => {
    try {
      await initServerBase();
      const snap = await fetchSnapshot();
      set({ envelope: snap, localPlayhead: snap.state.playhead_sec });
    } catch (err) {
      get().notify(`Could not connect to studio engine: ${err}`, "error");
    }
    fetchAiConnectionInfo()
      .then((info) => set({ aiInfo: info }))
      .catch(() => {});
  },

  dispatch: async (command) => {
    try {
      const next = await dispatchHumanCommand(command);
      set({ envelope: next });
    } catch (err) {
      get().notify(err instanceof Error ? err.message : String(err), "error");
    }
  },

  importMedia: async () => {
    try {
      const next = await pickAndImportMedia();
      if (next) {
        set({ envelope: next });
        get().notify("Media imported. Generating fast scrub proxy and waveform.", "success");
      }
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Media import failed", "error");
    }
  },

  saveProject: async () => {
    const st = get().envelope?.state;
    if (!st) return;
    try {
      const savedPath = await saveProjectWithDialog(st.name || "cadence_project");
      if (savedPath) {
        get().notify(`Saved ${savedPath.split(/[\\/]/).pop()}`, "success");
      }
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Could not save project", "error");
    }
  },

  openProject: async () => {
    try {
      const loaded = await openProjectWithDialog();
      if (loaded) {
        set({
          envelope: loaded,
          localPlayhead: loaded.state.playhead_sec,
          beatMarkers: [],
          lastBpm: null,
          isPlaying: false,
        });
        get().notify(`Opened ${loaded.state.name}`, "success");
      }
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Could not load project", "error");
    }
  },

  addAssetAtPlayhead: async (asset, trackId) => {
    const chosenTrack = trackId || (asset.kind === "audio" ? "track_audio_1" : "track_video_1");
    await get().dispatch({
      command: "add_media_clip",
      track_id: chosenTrack,
      asset_id: asset.id,
      start_sec: Math.round(get().localPlayhead * 1000) / 1000,
    });
  },

  addTextPreset: async (opts) => {
    await get().dispatch({
      command: "add_text_clip",
      track_id: "track_text_1",
      content: opts?.content ?? "Cadence Title",
      subtitle: opts?.subtitle ?? null,
      template_id: opts?.templateId ?? null,
      accent_color: opts?.accentColor ?? null,
      letter_spacing: opts?.letterSpacing ?? null,
      start_sec: Math.round(get().localPlayhead * 1000) / 1000,
      duration_sec: 4.0,
      font_size: opts?.fontSize ?? 64,
      color: "#F5F7FA",
      bg_color: opts?.bgColor === undefined ? null : opts.bgColor,
      animation: opts?.animation ?? "editorial_fade",
    });
  },

  addEffectPreset: async (effectId, name, intensity = 0.85) => {
    await get().dispatch({
      command: "add_effect_clip",
      track_id: "track_effect_1",
      effect_id: effectId,
      name,
      start_sec: Math.round(get().localPlayhead * 1000) / 1000,
      duration_sec: 3.0,
      intensity,
      params: {},
    });
  },

  addAdjustmentLayer: async (name = "Master Adjustment Layer") => {
    const st = get().envelope?.state;
    const totalDur =
      st?.clips.reduce((acc, c) => Math.max(acc, c.start_sec + c.duration_sec), 0) ?? 0;
    const startSec = totalDur > 0.2 ? 0 : Math.round(get().localPlayhead * 1000) / 1000;
    const durationSec = totalDur > 0.5 ? totalDur : 6.0;
    await get().dispatch({
      command: "add_adjustment_clip",
      track_id: "track_effect_1",
      start_sec: startSec,
      duration_sec: durationSec,
      name,
    });
    set({ mediaInspectorTab: "color" });
    get().notify("Added Adjustment Layer spanning timeline. Grade applies to all clips underneath.", "success");
  },

  addSfxPreset: async (sfxId, name) => {
    try {
      const startSec = Math.round(get().localPlayhead * 1000) / 1000;
      const next = await addBuiltinSfxToTimeline({
        sfx_id: sfxId,
        start_sec: startSec,
        track_id: "track_audio_1",
        volume: 0.9,
      });
      set({ envelope: next });
      get().notify(`Added ${name} at ${startSec.toFixed(2)}s`, "success");
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Failed to add SFX", "error");
    }
  },

  splitSelectedAtPlayhead: async () => {
    const { envelope, localPlayhead, dispatch, notify } = get();
    const selId = envelope?.state.selected_clip_id;
    const clip = selId ? envelope.state.clips.find((c) => c.id === selId) : null;
    if (!clip) {
      notify("Select a clip on the timeline to split at the playhead.");
      return;
    }
    if (
      localPlayhead <= clip.start_sec + 0.05 ||
      localPlayhead >= clip.start_sec + clip.duration_sec - 0.05
    ) {
      notify("Place the playhead inside the selected clip before splitting.");
      return;
    }
    await dispatch({ command: "split_clip", clip_id: clip.id, at_sec: localPlayhead });
  },

  setAspectPreset: async (width, height) => {
    await get().dispatch({ command: "set_project_settings", width, height });
  },

  runRemoveSilences: async (clip) => {
    set({ smartBusy: "silence" });
    try {
      const res = await removeSilencesSmart(clip.id);
      get().notify(
        `Removed ${res.analysis.silences.length} silent gaps (${res.analysis.total_silence_sec.toFixed(1)}s trimmed).`,
        "success",
      );
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Silence removal failed", "error");
    } finally {
      set({ smartBusy: null });
    }
  },

  runSplitOnScenes: async (clip) => {
    if (clip.kind.type !== "media") return;
    const mk = clip.kind;
    set({ smartBusy: "scenes" });
    try {
      const res = await detectScenesSmart(clip.id, 0.32);
      const spd = Math.max(0.1, Math.min(10, mk.speed || 1));
      const srcStart = mk.source_start_sec;
      const srcEnd = srcStart + clip.duration_sec * spd;
      const validCuts = res.cuts.filter((t) => t > srcStart + 0.15 && t < srcEnd - 0.15);
      if (validCuts.length === 0) {
        get().notify("No distinct scene cuts detected inside this clip.");
        return;
      }
      const boundaries = [srcStart, ...validCuts, srcEnd];
      const commands: Record<string, unknown>[] = [{ command: "delete_clip", clip_id: clip.id }];
      let cursor = clip.start_sec;
      for (let i = 0; i < boundaries.length - 1; i++) {
        const segSrcDur = boundaries[i + 1] - boundaries[i];
        const segDur = Math.max(0.1, segSrcDur / spd);
        commands.push({
          command: "add_media_clip",
          track_id: clip.track_id,
          asset_id: mk.asset_id,
          start_sec: Math.round(cursor * 1000) / 1000,
          duration_sec: Math.round(segDur * 1000) / 1000,
          source_start_sec: Math.round(boundaries[i] * 1000) / 1000,
          name: `${clip.name} [Scene ${i + 1}]`,
        });
        cursor += segDur;
      }
      await get().dispatch({
        command: "batch",
        label: `Split '${clip.name}' on ${validCuts.length} scene cuts`,
        commands,
      });
      get().notify(`Split clip into ${boundaries.length - 1} scenes.`, "success");
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Scene detection failed", "error");
    } finally {
      set({ smartBusy: null });
    }
  },

  runDetectBeats: async (clip) => {
    if (clip.kind.type !== "media") return;
    const mk = clip.kind;
    set({ smartBusy: "beats" });
    try {
      const res = await detectBeatsSmart(clip.id, 0.24, 0.65);
      const spd = Math.max(0.1, Math.min(10, mk.speed || 1));
      const srcStart = mk.source_start_sec;
      const srcEnd = srcStart + clip.duration_sec * spd;
      const timelineBeats = res.beats
        .filter((b) => b >= srcStart && b <= srcEnd)
        .map((b) => clip.start_sec + (b - srcStart) / spd);
      set({ beatMarkers: timelineBeats, showBeatMarkers: true, lastBpm: res.estimated_bpm });
      get().notify(
        `Detected ${timelineBeats.length} beats${res.estimated_bpm ? ` at ~${res.estimated_bpm} BPM` : ""}.`,
        "success",
      );
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Beat detection failed", "error");
    } finally {
      set({ smartBusy: null });
    }
  },

  runAutoDuck: async (clip, duckGain = 0.25) => {
    set({ smartBusy: "duck" });
    try {
      const res = await autoDuckMusicSmart(clip.id, duckGain);
      get().notify(
        res.duck_regions_count > 0
          ? `Auto-ducked music across ${res.duck_regions_count} dialogue span(s).`
          : "Cleared duck regions (no active dialogue spans found).",
        "success",
      );
    } catch (err) {
      get().notify(err instanceof Error ? err.message : "Auto-duck failed", "error");
    } finally {
      set({ smartBusy: null });
    }
  },
}));
