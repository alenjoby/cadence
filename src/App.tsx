import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  replyFrameCapture,
  replyRemoteExport,
  subscribeLiveState,
  type CaptureFrameRequestEvent,
  type ExportProjectRequestEvent,
} from "./api";
import { runUnifiedExport } from "./engine/exporter";
import { AiConnectModal } from "./components/AiConnectModal";
import { CanvasTimeline } from "./components/CanvasTimeline";
import { ExportModal } from "./components/ExportModal";
import { InspectorPanel } from "./components/InspectorPanel";
import { LeftLibraryPanel } from "./components/LeftLibraryPanel";
import { PreviewViewport } from "./components/PreviewViewport";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TopBar } from "./components/TopBar";
import { MediaPool } from "./engine/mediaPool";
import { playheadClock } from "./engine/playheadClock";
import { WebGLCompositor } from "./engine/webglCompositor";
import { useStudioStore } from "./store/useStudioStore";

export default function App() {
  const envelope = useStudioStore((s) => s.envelope);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const activeAdjustmentMaskId = useStudioStore((s) => s.activeAdjustmentMaskId);
  const showMaskOverlay = useStudioStore((s) => s.showMaskOverlay);
  const previewQuality = useStudioStore((s) => s.previewQuality);
  const showExportModal = useStudioStore((s) => s.showExportModal);
  const showAiModal = useStudioStore((s) => s.showAiModal);
  const showShortcutsModal = useStudioStore((s) => s.showShortcutsModal);
  const toast = useStudioStore((s) => s.toast);

  const hydrate = useStudioStore((s) => s.hydrate);
  const setEnvelope = useStudioStore((s) => s.setEnvelope);
  const setLocalPlayhead = useStudioStore((s) => s.setLocalPlayhead);
  const setIsPlaying = useStudioStore((s) => s.setIsPlaying);
  const setWebglError = useStudioStore((s) => s.setWebglError);
  const dispatch = useStudioStore((s) => s.dispatch);
  const saveProject = useStudioStore((s) => s.saveProject);
  const openProject = useStudioStore((s) => s.openProject);
  const splitSelectedAtPlayhead = useStudioStore((s) => s.splitSelectedAtPlayhead);
  const setLiveAiProgress = useStudioStore((s) => s.setLiveAiProgress);
  const setShowShortcutsModal = useStudioStore((s) => s.setShowShortcutsModal);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositorRef = useRef<WebGLCompositor | null>(null);
  const inspectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const inspectCompRef = useRef<WebGLCompositor | null>(null);
  const mediaPoolRef = useRef<MediaPool | null>(null);
  const scrubCommitTimerRef = useRef<number | null>(null);
  const pendingRenderRafRef = useRef<number | null>(null);
  const isScrubbingRef = useRef(false);
  const lastCommittedPlayheadRef = useRef(0);

  const renderPreviewNow = useCallback((overrideSec?: number) => {
    const store = useStudioStore.getState();
    const st = store.envelope?.state;
    const comp = compositorRef.current;
    const pool = mediaPoolRef.current;
    if (!st || !comp || !pool) return;
    const t = overrideSec ?? playheadClock.getTime();
    const aspect = st.settings.width / Math.max(1, st.settings.height);
    const maxW = store.previewQuality === "proxy" ? 960 : 1920;
    const maxV = store.previewQuality === "proxy" ? 540 : 1080;
    const previewW = aspect >= 1 ? Math.min(maxW, st.settings.width) : Math.min(maxV, st.settings.width);
    const previewH = Math.round(previewW / aspect);
    pool.setUseProxy(store.previewQuality === "proxy");
    comp.resize(previewW, previewH);
    comp.renderFrame(st, t, pool, {
      forExport: false,
      activeMaskId: store.activeAdjustmentMaskId,
      showMaskOverlay: store.showMaskOverlay,
    });
  }, []);

  // Initialize MediaPool once
  useEffect(() => {
    const pool = new MediaPool(() => renderPreviewNow());
    mediaPoolRef.current = pool;
    return () => {
      pool.dispose();
      mediaPoolRef.current = null;
      inspectCompRef.current?.dispose();
      inspectCompRef.current = null;
      inspectCanvasRef.current = null;
      if (pendingRenderRafRef.current) {
        cancelAnimationFrame(pendingRenderRafRef.current);
        pendingRenderRafRef.current = null;
      }
    };
  }, [renderPreviewNow]);

  // Dismiss instant HTML boot splash curtain once project state hydrates
  const hasEnvelope = envelope !== null;
  useEffect(() => {
    if (!hasEnvelope) return;
    const splash = document.getElementById("boot-splash");
    if (!splash) return;
    splash.classList.add("is-hidden");
    const timer = window.setTimeout(() => splash.remove(), 250);
    return () => window.clearTimeout(timer);
  }, [hasEnvelope]);

  // Initialize WebGL2 Compositor once canvas mounts
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    try {
      const comp = new WebGLCompositor(canvas, () => renderPreviewNow());
      compositorRef.current = comp;
      renderPreviewNow();
      return () => {
        comp.dispose();
        compositorRef.current = null;
      };
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : "WebGL2 initialization failed");
    }
  }, [renderPreviewNow, hasEnvelope, setWebglError]);

  // Live WebGL2 frame capture handler for AI MCP `inspect_frame`
  const handleCaptureFrameRequest = useCallback(async (req: CaptureFrameRequestEvent) => {
    const st = useStudioStore.getState().envelope?.state;
    const pool = mediaPoolRef.current;
    if (!st || !pool) {
      await replyFrameCapture(req.request_id, null, "studio not initialized");
      return;
    }

    const aspect = st.settings.width / Math.max(1, st.settings.height);
    const w = Math.max(160, Math.min(req.max_width || 512, st.settings.width));
    const h = Math.max(90, Math.round(w / aspect));
    try {
      if (!inspectCanvasRef.current) {
        inspectCanvasRef.current = document.createElement("canvas");
      }
      const offscreen = inspectCanvasRef.current;
      offscreen.width = w;
      offscreen.height = h;
      if (!inspectCompRef.current) {
        inspectCompRef.current = new WebGLCompositor(offscreen);
      }
      const comp = inspectCompRef.current;
      comp.resize(w, h);
      await comp.preloadLutsForState(st);
      await new Promise((r) => setTimeout(r, 0));
      await pool.seekExactForExport(st, req.time_sec);
      comp.renderFrame(st, req.time_sec, pool, { forExport: true });
      const rgba = comp.readRgbaFrame();
      let lumaSum = 0;
      let hiClip = 0;
      let shCrush = 0;
      let samples = 0;
      for (let i = 0; i < rgba.length; i += 16) {
        const l = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
        lumaSum += l;
        if (l > 0.94) hiClip++;
        if (l < 0.05) shCrush++;
        samples++;
      }
      const scopes =
        samples > 0
          ? {
              avg_luma: lumaSum / samples,
              hi_clip_pct: (hiClip / samples) * 100,
              sh_crush_pct: (shCrush / samples) * 100,
            }
          : undefined;
      const dataUrl = offscreen.toDataURL("image/jpeg", 0.72);
      const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      await replyFrameCapture(req.request_id, b64, undefined, scopes);
    } catch (err) {
      await replyFrameCapture(
        req.request_id,
        null,
        err instanceof Error ? err.message : String(err),
      );
    }
  }, []);

  const handleRemoteExportRequest = useCallback(async (req: ExportProjectRequestEvent) => {
    const store = useStudioStore.getState();
    const st = store.envelope?.state;
    const pool = mediaPoolRef.current;
    if (!st || !pool) {
      await replyRemoteExport(req.request_id, null, "studio not initialized");
      return;
    }
    store.notify(`AI rendering MP4 (${req.width}x${req.height})...`, "neutral");
    const controller = new AbortController();
    try {
      const done = await runUnifiedExport(
        st,
        pool,
        {
          outputPath: req.output_path,
          width: req.width,
          height: req.height,
          fps: req.fps,
          crf: req.crf,
        },
        controller.signal,
        () => {},
      );
      await replyRemoteExport(req.request_id, done);
      useStudioStore.getState().notify(
        `Exported MP4 via ${done.encoder || "H.264"} (${(done.size_bytes / (1024 * 1024)).toFixed(1)} MB)`,
        "success",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await replyRemoteExport(req.request_id, null, msg);
      useStudioStore.getState().notify(`Export failed: ${msg}`, "error");
    }
  }, []);

  // Hydrate initial state and subscribe to real-time Human/AI updates + AI vision/export requests
  useEffect(() => {
    hydrate();
    const unsub = subscribeLiveState(
      (nextEnv) => {
        setEnvelope(nextEnv);
        const nextPh = nextEnv.state.playhead_sec;
        if (
          !useStudioStore.getState().isPlaying &&
          !isScrubbingRef.current &&
          Math.abs(nextPh - lastCommittedPlayheadRef.current) > 0.005
        ) {
          lastCommittedPlayheadRef.current = nextPh;
          setLocalPlayhead(nextPh);
        }
      },
      handleCaptureFrameRequest,
      setLiveAiProgress,
      handleRemoteExportRequest,
    );
    return unsub;
  }, [
    hydrate,
    setEnvelope,
    setLocalPlayhead,
    handleCaptureFrameRequest,
    setLiveAiProgress,
    handleRemoteExportRequest,
  ]);

  // Sync decoders & coalesce preview render via rAF so rapid AI edits never freeze the cursor
  useEffect(() => {
    const st = envelope?.state;
    const pool = mediaPoolRef.current;
    if (!st || !pool) return;
    if (isPlaying) return;
    if (pendingRenderRafRef.current) {
      cancelAnimationFrame(pendingRenderRafRef.current);
    }
    pendingRenderRafRef.current = requestAnimationFrame(() => {
      pendingRenderRafRef.current = null;
      const latest = useStudioStore.getState();
      const latestSt = latest.envelope?.state;
      if (!latestSt || !mediaPoolRef.current) return;
      const t = playheadClock.getTime();
      mediaPoolRef.current.syncForPreview(latestSt, t, false);
      renderPreviewNow(t);
    });
  }, [envelope, activeAdjustmentMaskId, showMaskOverlay, previewQuality, isPlaying, renderPreviewNow]);

  const totalDuration = useMemo(() => {
    if (!envelope) return 0;
    return envelope.state.clips.reduce(
      (acc, c) => Math.max(acc, c.start_sec + c.duration_sec),
      0,
    );
  }, [envelope]);

  // Real-time 60fps playback loop driven by Media-Master Clock & playheadClock (zero React re-renders per frame)
  useEffect(() => {
    if (!isPlaying) {
      mediaPoolRef.current?.pauseAll();
      setLocalPlayhead(playheadClock.getTime());
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    let curSec = playheadClock.getTime();

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const store = useStudioStore.getState();
      const st = store.envelope?.state;
      const maxDur =
        st?.clips.reduce((acc, c) => Math.max(acc, c.start_sec + c.duration_sec), 0) ?? 0;

      const rawNext = curSec + dt;
      const masterSec =
        st && mediaPoolRef.current
          ? mediaPoolRef.current.getMasterPlaybackTime(st, rawNext)
          : null;
      let nextSec = masterSec ?? rawNext;
      if (maxDur > 0 && nextSec >= maxDur) {
        nextSec = maxDur;
        playheadClock.setTime(nextSec);
        setLocalPlayhead(nextSec);
        setIsPlaying(false);
        dispatch({ command: "set_playhead", sec: nextSec });
        return;
      }

      curSec = nextSec;
      playheadClock.setTime(nextSec);
      if (st && mediaPoolRef.current) {
        mediaPoolRef.current.syncForPreview(st, nextSec, true);
        renderPreviewNow(nextSec);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, dispatch, setLocalPlayhead, setIsPlaying, renderPreviewNow]);

  const handleScrubPlayhead = useCallback(
    (sec: number, commit: boolean) => {
      const clamped = Math.max(0, sec);
      const rounded = Math.round(clamped * 1000) / 1000;
      const store = useStudioStore.getState();
      isScrubbingRef.current = true;
      if (store.isPlaying) setIsPlaying(false);
      setLocalPlayhead(clamped);
      if (store.envelope?.state && mediaPoolRef.current) {
        mediaPoolRef.current.syncForPreview(store.envelope.state, clamped, false);
        renderPreviewNow(clamped);
      }
      if (scrubCommitTimerRef.current) {
        window.clearTimeout(scrubCommitTimerRef.current);
        scrubCommitTimerRef.current = null;
      }
      if (commit) {
        lastCommittedPlayheadRef.current = rounded;
        dispatch({ command: "set_playhead", sec: rounded }).finally(() => {
          isScrubbingRef.current = false;
        });
      } else {
        scrubCommitTimerRef.current = window.setTimeout(() => {
          scrubCommitTimerRef.current = null;
          lastCommittedPlayheadRef.current = rounded;
          dispatch({ command: "set_playhead", sec: rounded }).finally(() => {
            isScrubbingRef.current = false;
          });
        }, 160);
      }
    },
    [dispatch, setIsPlaying, setLocalPlayhead, renderPreviewNow],
  );

  // Global Pro Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const store = useStudioStore.getState();
      const st = store.envelope?.state;
      if (!st) return;

      if (e.code === "Space") {
        e.preventDefault();
        store.togglePlaying();
      } else if (e.key === "?") {
        e.preventDefault();
        setShowShortcutsModal(!store.showShortcutsModal);
      } else if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        dispatch({ command: "undo" });
      } else if (
        (mod && e.key.toLowerCase() === "y") ||
        (mod && e.shiftKey && e.key.toLowerCase() === "z")
      ) {
        e.preventDefault();
        dispatch({ command: "redo" });
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveProject();
      } else if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        openProject();
      } else if ((mod && e.key.toLowerCase() === "b") || (!mod && e.key.toLowerCase() === "s")) {
        e.preventDefault();
        splitSelectedAtPlayhead();
      } else if (mod && e.key.toLowerCase() === "d" && st.selected_clip_id) {
        e.preventDefault();
        dispatch({ command: "duplicate_clip", clip_id: st.selected_clip_id });
      } else if ((e.key === "Delete" || e.key === "Backspace") && st.selected_clip_id) {
        e.preventDefault();
        dispatch({ command: "delete_clip", clip_id: st.selected_clip_id });
      } else if (e.key === "k" || e.key === "K") {
        setIsPlaying(false);
      } else if (e.key === "l" || e.key === "L") {
        setIsPlaying(true);
      } else if (e.key === "j" || e.key === "J") {
        setIsPlaying(false);
        handleScrubPlayhead(Math.max(0, playheadClock.getTime() - 1), true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const step = e.shiftKey ? 1.0 : 1 / (st.settings.fps || 30);
        handleScrubPlayhead(Math.max(0, playheadClock.getTime() - step), true);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? 1.0 : 1 / (st.settings.fps || 30);
        handleScrubPlayhead(playheadClock.getTime() + step, true);
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        dispatch({
          command: "set_zoom",
          px_per_sec: Math.min(280, Math.round(st.zoom_px_per_sec * 1.35 * 100) / 100),
        });
      } else if (mod && e.key === "-") {
        e.preventDefault();
        dispatch({
          command: "set_zoom",
          px_per_sec: Math.max(0.2, Math.round((st.zoom_px_per_sec / 1.35) * 100) / 100),
        });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    dispatch,
    saveProject,
    openProject,
    splitSelectedAtPlayhead,
    setIsPlaying,
    handleScrubPlayhead,
    setShowShortcutsModal,
  ]);

  if (!envelope) {
    return null;
  }

  return (
    <div className="h-[100dvh] w-full max-w-full bg-[var(--bg-void)] text-[var(--text-primary)] flex flex-col overflow-hidden">
      <TopBar />

      {/* Main 3-Pane Studio Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <LeftLibraryPanel />
        <PreviewViewport
          canvasRef={previewCanvasRef}
          totalDuration={totalDuration}
          onScrubPlayhead={handleScrubPlayhead}
        />
        <InspectorPanel onJumpToTime={(sec) => handleScrubPlayhead(sec, true)} />
      </div>

      {/* Bottom 60fps Multi-Track Canvas Timeline */}
      <section className="h-[296px] shrink-0 border-t border-[var(--border-strong)]">
        <CanvasTimeline onScrubPlayhead={handleScrubPlayhead} />
      </section>

      {/* Modals */}
      {showExportModal && mediaPoolRef.current && <ExportModal mediaPool={mediaPoolRef.current} />}
      {showAiModal && <AiConnectModal />}
      {showShortcutsModal && <ShortcutsModal />}

      {/* Contextual Status Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[9px] border text-xs font-medium shadow-[0_12px_32px_rgba(4,6,10,0.75)] backdrop-blur-md transition-all ${
            toast.tone === "error"
              ? "bg-[#2A1619]/95 border-[#E05A5A]/45 text-red-200"
              : toast.tone === "success"
                ? "bg-[#16241E]/95 border-[#46B881]/45 text-[#A4E8C5]"
                : "bg-[var(--bg-elevated)]/95 border-[var(--border-strong)] text-[var(--text-primary)]"
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
