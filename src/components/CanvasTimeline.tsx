import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FilmStrip,
  LockSimple,
  LockSimpleOpen,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  MusicNotes,
  Sliders,
  SpeakerHigh,
  SpeakerSlash,
  Stack,
  TextT,
} from "@phosphor-icons/react";
import { addBuiltinSfxToTimeline } from "../api";
import { evaluateInstantClipSpeed } from "../engine/mediaPool";
import { playheadClock } from "../engine/playheadClock";
import { useStudioStore } from "../store/useStudioStore";
import type { Clip, MediaAsset, Track } from "../types";
import { InfoTip } from "./InfoTip";

interface CanvasTimelineProps {
  onScrubPlayhead: (sec: number, commit: boolean) => void;
}

const RULER_H = 28;
const TRACK_H = 48;
const HANDLE_W = 10;
const HEADER_W = 166;
const SNAP_THRESHOLD_PX = 8;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 280;

type DragMode =
  | { kind: "scrub" }
  | {
      kind: "move";
      clip: Clip;
      startClientX: number;
      origStartSec: number;
      currentStartSec: number;
      targetTrackId: string;
      snapSec: number | null;
    }
  | {
      kind: "trim_start";
      clip: Clip;
      startClientX: number;
      deltaSec: number;
      snapSec: number | null;
    }
  | {
      kind: "trim_end";
      clip: Clip;
      startClientX: number;
      deltaSec: number;
      snapSec: number | null;
    };

function formatRulerTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function formatPlayheadPill(sec: number, fps = 30): string {
  const s = Math.max(0, sec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const whole = Math.floor(s % 60);
  const frames = Math.floor((s - Math.floor(s)) * fps);
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

function zoomToSlider(z: number): number {
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  return Math.round(
    ((Math.log(clamped) - Math.log(MIN_ZOOM)) / (Math.log(MAX_ZOOM) - Math.log(MIN_ZOOM))) * 1000,
  );
}

function sliderToZoom(v: number): number {
  const t = Math.max(0, Math.min(1, v / 1000));
  return Math.exp(Math.log(MIN_ZOOM) + t * (Math.log(MAX_ZOOM) - Math.log(MIN_ZOOM)));
}

function trackColors(kind: Track["kind"]): { fill: string; accent: string; text: string } {
  switch (kind) {
    case "video":
      return { fill: "#7594B4", accent: "#A7E8B5", text: "#101720" };
    case "overlay":
      return { fill: "#7BA5A8", accent: "#A7E8B5", text: "#101A1B" };
    case "text":
      return { fill: "#BA927C", accent: "#A7E8B5", text: "#1D130E" };
    case "effect":
      return { fill: "#9387BD", accent: "#A89EE8", text: "#14111E" };
    case "audio":
      return { fill: "#6E9B80", accent: "#A7E8B5", text: "#0F1B14" };
  }
}

function trackIcon(kind: Track["kind"]): React.ReactNode {
  switch (kind) {
    case "video":
      return <FilmStrip size={12} />;
    case "overlay":
      return <Stack size={12} />;
    case "text":
      return <TextT size={12} />;
    case "effect":
      return <Sliders size={12} />;
    case "audio":
      return <MusicNotes size={12} />;
  }
}

function clipColors(clip: Clip): { fill: string; accent: string; text: string } {
  if (clip.kind.type === "text") return { fill: "#BA927C", accent: "#A7E8B5", text: "#1D130E" };
  if (clip.kind.type === "adjustment") return { fill: "#D0A65E", accent: "#FFF1C9", text: "#1F1607" };
  if (clip.kind.type === "effect") return { fill: "#9387BD", accent: "#A89EE8", text: "#14111E" };
  return { fill: "#7594B4", accent: "#A7E8B5", text: "#101720" };
}

function canMoveClipToTrack(
  clip: Clip,
  targetTrack: Track,
  asset?: MediaAsset,
): boolean {
  if (targetTrack.locked) return false;
  if (clip.kind.type === "text") return targetTrack.kind === "text";
  if (clip.kind.type === "adjustment") {
    return targetTrack.kind === "effect" || targetTrack.kind === "overlay";
  }
  if (clip.kind.type === "effect") return targetTrack.kind === "effect";
  if (asset?.kind === "audio") return targetTrack.kind === "audio";
  return targetTrack.kind === "video" || targetTrack.kind === "overlay" || targetTrack.kind === "audio";
}

function pickTickStep(pxPerSec: number): { major: number; minor: number } {
  if (pxPerSec >= 160) return { major: 1, minor: 0.2 };
  if (pxPerSec >= 75) return { major: 1, minor: 0.5 };
  if (pxPerSec >= 38) return { major: 2, minor: 0.5 };
  if (pxPerSec >= 18) return { major: 5, minor: 1 };
  if (pxPerSec >= 9) return { major: 10, minor: 2 };
  if (pxPerSec >= 3.5) return { major: 30, minor: 5 };
  if (pxPerSec >= 1.5) return { major: 60, minor: 15 };
  if (pxPerSec >= 0.45) return { major: 300, minor: 60 };
  return { major: 600, minor: 120 };
}

export const CanvasTimeline: React.FC<CanvasTimelineProps> = ({ onScrubPlayhead }) => {
  const envelope = useStudioStore((s) => s.envelope);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const beatMarkers = useStudioStore((s) => s.beatMarkers);
  const showBeatMarkers = useStudioStore((s) => s.showBeatMarkers);
  const setShowBeatMarkers = useStudioStore((s) => s.setShowBeatMarkers);
  const setEnvelope = useStudioStore((s) => s.setEnvelope);
  const liveAiStatus = useStudioStore((s) => s.liveAiStatus);
  const dispatch = useStudioStore((s) => s.dispatch);
  const setMediaInspectorTab = useStudioStore((s) => s.setMediaInspectorTab);
  const setInspectorMode = useStudioStore((s) => s.setInspectorMode);
  const notify = useStudioStore((s) => s.notify);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(900);
  const [scrollSec, setScrollSec] = useState(0);
  const [drag, setDrag] = useState<DragMode | null>(null);
  const [dropSeam, setDropSeam] = useState<{ clipId: string; x: number; y: number } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string>("default");
  const dragRef = useRef<DragMode | null>(null);
  dragRef.current = drag;
  const scrollSecRef = useRef(0);
  scrollSecRef.current = scrollSec;
  const playheadSecRef = useRef(playheadClock.getTime());
  const manualScrollWhilePlayingRef = useRef(false);

  const state = envelope?.state;
  const pxPerSec = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, state?.zoom_px_per_sec || 72));

  const effectiveBeatMarkers = useMemo(() => {
    if (!showBeatMarkers) return [];
    if (beatMarkers.length > 0) return beatMarkers;
    if (!state) return [];
    const assetById = new Map(state.assets.map((a) => [a.id, a]));
    const pts: number[] = [];
    for (const c of state.clips) {
      if (c.kind.type !== "media") continue;
      const a = assetById.get(c.kind.asset_id);
      if (!a || a.kind !== "audio" || !a.beat_times || a.beat_times.length === 0) continue;
      const spd = Math.max(0.1, Math.min(10, c.kind.speed || 1));
      const srcStart = c.kind.source_start_sec || 0;
      const srcEnd = srcStart + c.duration_sec * spd;
      for (const b of a.beat_times) {
        if (b >= srcStart && b <= srcEnd) {
          pts.push(c.start_sec + (b - srcStart) / spd);
        }
      }
    }
    return pts.sort((a, b) => a - b);
  }, [showBeatMarkers, beatMarkers, state]);

  const totalDuration = useMemo(() => {
    if (!state) return 30;
    const maxEnd = state.clips.reduce((acc, c) => Math.max(acc, c.start_sec + c.duration_sec), 0);
    return Math.max(30, maxEnd + Math.max(15, maxEnd * 0.08), playheadSecRef.current + 10);
  }, [state]);

  const visibleSec = Math.max(1, viewportWidth / pxPerSec);
  const maxScrollSec = Math.max(0, totalDuration - visibleSec * 0.65);

  useEffect(() => {
    setScrollSec((prev) => Math.max(0, Math.min(maxScrollSec, prev)));
  }, [maxScrollSec]);

  useEffect(() => {
    manualScrollWhilePlayingRef.current = false;
  }, [isPlaying]);

  const canvasHeight = RULER_H + (state?.tracks.length ?? 5) * TRACK_H + 12;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setViewportWidth(Math.max(320, el.clientWidth));
    });
    ro.observe(el);
    setViewportWidth(Math.max(320, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  const timeToX = useCallback((sec: number) => (sec - scrollSec) * pxPerSec, [scrollSec, pxPerSec]);
  const xToTime = useCallback(
    (x: number) => Math.max(0, scrollSec + x / pxPerSec),
    [scrollSec, pxPerSec],
  );

  const getSnapTargets = useCallback(
    (excludeClipId?: string): number[] => {
      const targets = [0, playheadSecRef.current, ...effectiveBeatMarkers];
      if (!state) return targets;
      for (const c of state.clips) {
        if (c.id === excludeClipId) continue;
        targets.push(c.start_sec, c.start_sec + c.duration_sec);
      }
      return targets;
    },
    [state, effectiveBeatMarkers],
  );

  const snapTime = useCallback(
    (rawSec: number, excludeClipId?: string): { snapped: number; guide: number | null } => {
      const threshSec = SNAP_THRESHOLD_PX / pxPerSec;
      let best = rawSec;
      let bestDist = threshSec;
      let guide: number | null = null;
      for (const t of getSnapTargets(excludeClipId)) {
        const d = Math.abs(rawSec - t);
        if (d < bestDist) {
          bestDist = d;
          best = t;
          guide = t;
        }
      }
      return { snapped: Math.max(0, best), guide };
    },
    [getSnapTargets, pxPerSec],
  );

  // Virtualized 60fps HTML5 Canvas Render (NEVER exceeds viewport width - works on 10-hour movies!)
  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !state) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(viewportWidth * dpr);
    const targetH = Math.floor(canvasHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    const viewStart = scrollSec;
    const viewEnd = scrollSec + visibleSec;

    // Base fill
    ctx.fillStyle = "#14151A";
    ctx.fillRect(0, 0, viewportWidth, canvasHeight);

    // Track lane stripes
    state.tracks.forEach((tr, idx) => {
      const y = RULER_H + idx * TRACK_H;
      ctx.fillStyle = idx % 2 === 0 ? "#17181E" : "#14151A";
      ctx.fillRect(0, y, viewportWidth, TRACK_H);

      if (tr.muted) {
        ctx.fillStyle = "rgba(0, 0, 0, 0.36)";
        ctx.fillRect(0, y, viewportWidth, TRACK_H);
      }

      ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + TRACK_H - 0.5);
      ctx.lineTo(viewportWidth, y + TRACK_H - 0.5);
      ctx.stroke();
    });

    // Ruler background
    ctx.fillStyle = "#1A1C22";
    ctx.fillRect(0, 0, viewportWidth, RULER_H);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(viewportWidth, RULER_H - 0.5);
    ctx.stroke();

    // Virtualized Ruler Ticks (only inside [viewStart, viewEnd])
    const { major, minor } = pickTickStep(pxPerSec);
    const firstTick = Math.floor(viewStart / minor) * minor;
    ctx.font = '500 10px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textBaseline = "top";

    const maxTicks = 400;
    let tickCount = 0;
    for (
      let t = Math.max(0, firstTick);
      t <= viewEnd + minor && tickCount < maxTicks;
      t = Math.round((t + minor) * 1000) / 1000
    ) {
      tickCount++;
      const x = Math.round(timeToX(t)) + 0.5;
      if (x < -40 || x > viewportWidth + 40) continue;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 0.002;
      if (isMajor) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
        ctx.beginPath();
        ctx.moveTo(x, RULER_H - 9);
        ctx.lineTo(x, RULER_H);
        ctx.stroke();

        ctx.fillStyle = "rgba(158, 164, 176, 0.85)";
        ctx.fillText(formatRulerTime(t), x + 5, 6);

        ctx.strokeStyle = "rgba(255, 255, 255, 0.028)";
        ctx.beginPath();
        ctx.moveTo(x, RULER_H);
        ctx.lineTo(x, canvasHeight);
        ctx.stroke();
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
        ctx.beginPath();
        ctx.moveTo(x, RULER_H - 4);
        ctx.lineTo(x, RULER_H);
        ctx.stroke();
      }
    }

    // Virtualized Clips
    const trackIndex = new Map(state.tracks.map((t, i) => [t.id, i]));
    const trackById = new Map(state.tracks.map((t) => [t.id, t]));
    const assetById = new Map(state.assets.map((a) => [a.id, a]));

    for (const clip of state.clips) {
      let drawStart = clip.start_sec;
      let drawDur = clip.duration_sec;
      let drawTrackId = clip.track_id;

      if (drag && drag.kind === "move" && drag.clip.id === clip.id) {
        drawStart = drag.currentStartSec;
        drawTrackId = drag.targetTrackId;
      } else if (drag && drag.kind === "trim_start" && drag.clip.id === clip.id) {
        const clamped = Math.max(-clip.start_sec, Math.min(clip.duration_sec - 0.1, drag.deltaSec));
        drawStart = clip.start_sec + clamped;
        drawDur = clip.duration_sec - clamped;
      } else if (drag && drag.kind === "trim_end" && drag.clip.id === clip.id) {
        drawDur = Math.max(0.1, clip.duration_sec + drag.deltaSec);
      }

      // Viewport cull: skip off-screen clips
      if (drawStart + drawDur < viewStart - 1 || drawStart > viewEnd + 1) continue;

      const laneIdx = trackIndex.get(drawTrackId);
      if (laneIdx === undefined) continue;

      const rawX = timeToX(drawStart);
      const rawW = Math.max(10, drawDur * pxPerSec);
      // Clamp visual drawing bounds cleanly to viewport for huge multi-hour clips
      const visX = Math.max(-8, rawX);
      const visRight = Math.min(viewportWidth + 8, rawX + rawW);
      const visW = Math.max(8, visRight - visX);

      const y = RULER_H + laneIdx * TRACK_H + 5;
      const h = TRACK_H - 10;

      const track = trackById.get(drawTrackId);
      const isSelected = state.selected_clip_id === clip.id;
      const palette =
        track?.kind === "audio"
          ? { fill: "#6E9B80", accent: "#A7E8B5", text: "#0F1B14" }
          : track?.kind === "overlay"
            ? { fill: "#7BA5A8", accent: "#A7E8B5", text: "#101A1B" }
            : clipColors(clip);

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(visX, y, visW, h, 8);
      ctx.fillStyle = palette.fill;
      ctx.fill();

      // Real FFmpeg audio waveform envelope (culled to visible pixels only!)
      if (clip.kind.type === "media") {
        const asset = assetById.get(clip.kind.asset_id);
        const peaks = asset?.waveform_peaks;
        if (asset?.has_audio && visW > 24 && peaks && peaks.length > 0) {
          ctx.fillStyle = "rgba(16, 23, 30, 0.30)";
          const startPx = Math.max(6, Math.floor(visX + 6));
          const endPx = Math.min(viewportWidth - 6, Math.floor(visRight - 6));
          const spd = Math.max(0.1, Math.min(10, clip.kind.speed || 1));
          const assetDur = Math.max(0.1, asset.duration_sec);

          for (let px = startPx; px < endPx; px += 3) {
            const tAtPx = xToTime(px);
            const localSec = Math.max(0, Math.min(drawDur, tAtPx - drawStart));
            const srcT = clip.kind.reversed
              ? Math.max(0, clip.kind.source_start_sec + drawDur * spd - localSec * spd)
              : clip.kind.source_start_sec + localSec * spd;
            const idx = Math.max(
              0,
              Math.min(peaks.length - 1, Math.floor((srcT / assetDur) * peaks.length)),
            );
            const amp = Math.max(0.08, Math.min(1, peaks[idx] ?? 0.1));
            const bh = Math.max(2, amp * (h * 0.44));
            ctx.fillRect(px, y + h - bh - 4, 1.8, bh);
          }
        }
        // Subtle amber ducking envelope band on music clips with auto-duck regions
        if (clip.kind.duck_regions && clip.kind.duck_regions.length > 0) {
          ctx.fillStyle = "rgba(245, 199, 122, 0.25)";
          for (const d of clip.kind.duck_regions) {
            const dx0 = Math.max(visX, timeToX(drawStart + d.start_sec));
            const dx1 = Math.min(visRight, timeToX(drawStart + d.end_sec));
            if (dx1 > dx0 + 2) {
              ctx.fillRect(dx0, y + 3, dx1 - dx0, 4);
            }
          }
        }
      }

      // Draw purple Speed Ramp curve overlay on retimed clips
      if (clip.kind.type === "media" && clip.kind.speed_points && clip.kind.speed_points.length > 0 && visW > 24) {
        ctx.save();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.65)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        const steps = 16;
        for (let si = 0; si <= steps; si++) {
          const frac = si / steps;
          const sx = visX + frac * visW;
          const spd = evaluateInstantClipSpeed(clip, frac * drawDur);
          const sy = y + h - 4 - Math.min(1, spd / 4.0) * (h * 0.55);
          if (si === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Clip border
      const isAiTarget = liveAiStatus?.targetClipId === clip.id;
      ctx.strokeStyle = isAiTarget
        ? "#A89EE8"
        : isSelected
          ? "#A7E8B5"
          : "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = isAiTarget || isSelected ? 2 : 1;
      ctx.beginPath();
      ctx.roundRect(visX + 0.5, y + 0.5, Math.max(1, visW - 1), h - 1, 8);
      ctx.stroke();

      // Clip label (stays visible pinned near left viewport edge for long clips!)
      ctx.save();
      ctx.beginPath();
      ctx.rect(visX + 8, y, Math.max(0, visW - 16), h);
      ctx.clip();
      const labelX = Math.max(8, rawX + 10);
      ctx.fillStyle = palette.text;
      ctx.font = '600 11px "IBM Plex Sans", system-ui, sans-serif';
      ctx.textBaseline = "middle";
      const label =
        clip.kind.type === "text"
          ? `T  ${clip.kind.content}`
          : clip.kind.type === "adjustment"
            ? `Adj  ${clip.name}`
            : clip.kind.type === "effect"
              ? `fx  ${clip.name}`
              : clip.kind.type === "media" && clip.kind.speed_points && clip.kind.speed_points.length > 0
                ? `${clip.name} [Ramp]`
                : clip.name;
      ctx.fillText(label, labelX, y + h * 0.42);

      if (visW > 84) {
        ctx.fillStyle = "rgba(16, 20, 26, 0.65)";
        ctx.font = '500 9.5px "IBM Plex Mono", ui-monospace, monospace';
        ctx.fillText(`${formatRulerTime(drawDur)}`, labelX, y + h * 0.77);
      }
      ctx.restore();

      // Keyframe diamonds
      if (clip.keyframes && clip.keyframes.length > 0) {
        for (const kf of clip.keyframes) {
          const kx = timeToX(drawStart + kf.time_sec);
          if (kx < visX + 5 || kx > visRight - 5) continue;
          const ky = y + h - 7;
          ctx.save();
          ctx.translate(kx, ky);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = "#A7E8B5";
          ctx.fillRect(-3.4, -3.4, 6.8, 6.8);
          ctx.strokeStyle = "#12151B";
          ctx.lineWidth = 1;
          ctx.strokeRect(-3.4, -3.4, 6.8, 6.8);
          ctx.restore();
        }
      }

      // Outgoing transition connector badge
      const endX = rawX + rawW;
      if (clip.transition_out && rawW > 20 && endX >= 0 && endX <= viewportWidth + 16) {
        const transW = Math.min(rawW * 0.6, Math.max(10, clip.transition_out.duration_sec * pxPerSec));
        ctx.save();
        ctx.fillStyle = "rgba(167, 232, 181, 0.22)";
        ctx.beginPath();
        ctx.moveTo(endX - transW, y + h);
        ctx.lineTo(endX, y + 4);
        ctx.lineTo(endX, y + h);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Trim & extend edge handles on selected clip
      if (isSelected && rawW >= 18) {
        if (rawX >= -6 && rawX <= viewportWidth) {
          ctx.fillStyle = "#A7E8B5";
          ctx.beginPath();
          ctx.roundRect(rawX, y + 1, 6, h - 2, [7, 0, 0, 7]);
          ctx.fill();
          ctx.fillStyle = "#111E16";
          ctx.fillRect(rawX + 2.2, y + h * 0.34, 1.5, h * 0.32);
        }
        if (endX >= 0 && endX <= viewportWidth + 6) {
          ctx.fillStyle = "#A7E8B5";
          ctx.beginPath();
          ctx.roundRect(endX - 6, y + 1, 6, h - 2, [0, 7, 7, 0]);
          ctx.fill();
          ctx.fillStyle = "#111E16";
          ctx.fillRect(endX - 3.7, y + h * 0.34, 1.5, h * 0.32);
        }
      }

      ctx.restore();
    }

    // Centered Transition Bowtie Badges straddling the seam between clips
    for (const clip of state.clips) {
      if (!clip.transition_out) continue;
      const laneIdx = state.tracks.findIndex((t) => t.id === clip.track_id);
      if (laneIdx < 0) continue;
      const seamX = timeToX(clip.start_sec + clip.duration_sec);
      if (seamX < -24 || seamX > viewportWidth + 24) continue;
      const cy = RULER_H + laneIdx * TRACK_H + TRACK_H * 0.5;
      const isSel = state.selected_clip_id === clip.id;
      ctx.save();
      ctx.fillStyle = isSel ? "#A7E8B5" : "#181A22";
      ctx.strokeStyle = isSel ? "#FFFFFF" : "#A7E8B5";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(seamX - 13, cy - 10, 26, 20, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isSel ? "#111E16" : "#A7E8B5";
      ctx.beginPath();
      ctx.moveTo(seamX - 7, cy - 5);
      ctx.lineTo(seamX - 1, cy);
      ctx.lineTo(seamX - 7, cy + 5);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(seamX + 7, cy - 5);
      ctx.lineTo(seamX + 1, cy);
      ctx.lineTo(seamX + 7, cy + 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Glowing drop-target highlight when dragging a transition onto a cut seam
    if (dropSeam) {
      ctx.save();
      ctx.fillStyle = "rgba(167, 232, 181, 0.25)";
      ctx.strokeStyle = "#A7E8B5";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(dropSeam.x - 16, dropSeam.y - 13, 32, 26, 8);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Magnetic snap guide line
    if (drag && "snapSec" in drag && drag.snapSec !== null) {
      const sx = Math.round(timeToX(drag.snapSec)) + 0.5;
      if (sx >= 0 && sx <= viewportWidth) {
        ctx.save();
        ctx.strokeStyle = "rgba(167, 232, 181, 0.72)";
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sx, RULER_H);
        ctx.lineTo(sx, canvasHeight);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Colored pentagonal marker pins for detected beats
    if (effectiveBeatMarkers.length > 0) {
      const pinPalette = ["#A89EE8", "#A7E8B5", "#E09B7E"];
      effectiveBeatMarkers.forEach((bt, idx) => {
        if (bt < viewStart - 1 || bt > viewEnd + 1) return;
        const bx = Math.round(timeToX(bt)) + 0.5;
        const pinColor = pinPalette[idx % pinPalette.length];
        ctx.fillStyle = pinColor;
        ctx.beginPath();
        ctx.moveTo(bx - 3.5, 4);
        ctx.lineTo(bx + 3.5, 4);
        ctx.lineTo(bx + 3.5, 11);
        ctx.lineTo(bx, 15);
        ctx.lineTo(bx - 3.5, 11);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = "rgba(168, 158, 232, 0.22)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx, RULER_H);
        ctx.lineTo(bx, canvasHeight);
        ctx.stroke();
      });
    }

    // Live AI Co-Edit Cursor Needle
    if (liveAiStatus && liveAiStatus.targetSec !== null) {
      const aiX = Math.round(timeToX(liveAiStatus.targetSec)) + 0.5;
      if (aiX >= -40 && aiX <= viewportWidth + 40) {
        ctx.save();
        ctx.strokeStyle = "#A89EE8";
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(aiX, 18);
        ctx.lineTo(aiX, canvasHeight);
        ctx.stroke();
        ctx.setLineDash([]);

        const aiTag = "AI";
        ctx.font = '700 9px "IBM Plex Mono", ui-monospace, monospace';
        const tagW = Math.ceil(ctx.measureText(aiTag).width) + 10;
        const tagX = Math.max(2, Math.min(viewportWidth - tagW - 2, aiX - tagW / 2));
        ctx.fillStyle = "#A89EE8";
        ctx.beginPath();
        ctx.roundRect(tagX, 3, tagW, 14, 4);
        ctx.fill();
        ctx.fillStyle = "#101118";
        ctx.textBaseline = "middle";
        ctx.fillText(aiTag, tagX + 5, 10.5);
        ctx.restore();
      }
    }

    // Mint Green Playhead Needle + Rounded Timecode Pill Cap
    const phSec = playheadSecRef.current;
    const phX = Math.round(timeToX(phSec)) + 0.5;
    if (phX >= -40 && phX <= viewportWidth + 40) {
      ctx.strokeStyle = "#A7E8B5";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(phX, 18);
      ctx.lineTo(phX, canvasHeight);
      ctx.stroke();

      const tcText = formatPlayheadPill(phSec, state.settings.fps);
      ctx.font = '600 9.5px "IBM Plex Mono", ui-monospace, monospace';
      const pillW = Math.ceil(ctx.measureText(tcText).width) + 12;
      const pillH = 16;
      const pillX = Math.max(2, Math.min(viewportWidth - pillW - 2, phX - pillW / 2));
      ctx.fillStyle = "#A7E8B5";
      ctx.beginPath();
      ctx.roundRect(pillX, 3, pillW, pillH, 5);
      ctx.fill();

      ctx.fillStyle = "#111E16";
      ctx.textBaseline = "middle";
      ctx.fillText(tcText, pillX + 6, 3 + pillH / 2 + 0.5);
    }

    ctx.restore();
  }, [
    state,
    beatMarkers,
    liveAiStatus,
    pxPerSec,
    viewportWidth,
    canvasHeight,
    scrollSec,
    visibleSec,
    drag,
    dropSeam,
    timeToX,
    xToTime,
  ]);

  const drawTimelineRef = useRef(drawTimeline);
  drawTimelineRef.current = drawTimeline;
  const clockDrawRafRef = useRef<number | null>(null);

  useEffect(() => {
    drawTimeline();
  }, [drawTimeline]);

  useEffect(() => {
    const unsub = playheadClock.subscribe((sec) => {
      playheadSecRef.current = sec;
      if (isPlaying && !manualScrollWhilePlayingRef.current) {
        const cur = scrollSecRef.current;
        if (sec > cur + visibleSec * 0.9 || sec < cur) {
          setScrollSec(Math.max(0, Math.min(maxScrollSec, sec - visibleSec * 0.15)));
        }
      }
      if (clockDrawRafRef.current === null) {
        clockDrawRafRef.current = requestAnimationFrame(() => {
          clockDrawRafRef.current = null;
          drawTimelineRef.current();
        });
      }
    });
    return () => {
      unsub();
      if (clockDrawRafRef.current !== null) {
        cancelAnimationFrame(clockDrawRafRef.current);
        clockDrawRafRef.current = null;
      }
    };
  }, [isPlaying, visibleSec, maxScrollSec]);

  const hitTest = useCallback(
    (localX: number, localY: number): { clip: Clip; edge: "start" | "end" | "body" } | null => {
      if (!state || localY < RULER_H) return null;
      const laneIdx = Math.floor((localY - RULER_H) / TRACK_H);
      const track = state.tracks[laneIdx];
      if (!track) return null;

      for (let i = state.clips.length - 1; i >= 0; i--) {
        const clip = state.clips[i];
        if (clip.track_id !== track.id) continue;
        const x1 = timeToX(clip.start_sec);
        const x2 = x1 + Math.max(10, clip.duration_sec * pxPerSec);
        if (localX >= x1 - 2 && localX <= x2 + 2) {
          if (localX <= x1 + HANDLE_W) return { clip, edge: "start" };
          if (localX >= x2 - HANDLE_W) return { clip, edge: "end" };
          return { clip, edge: "body" };
        }
      }
      return null;
    },
    [state, pxPerSec, timeToX],
  );

  const getLocalCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  if (!state) return null;

  const setZoom = (val: number) => {
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(val * 100) / 100));
    dispatch({ command: "set_zoom", px_per_sec: next });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = getLocalCoords(e.clientX, e.clientY);

    if (y < RULER_H) {
      manualScrollWhilePlayingRef.current = false;
      onScrubPlayhead(xToTime(x), false);
      setDrag({ kind: "scrub" });
      return;
    }

    for (const c of state.clips) {
      if (!c.transition_out) continue;
      const laneIdx = state.tracks.findIndex((t) => t.id === c.track_id);
      if (laneIdx < 0) continue;
      const seamX = timeToX(c.start_sec + c.duration_sec);
      const cy = RULER_H + laneIdx * TRACK_H + TRACK_H * 0.5;
      if (Math.abs(x - seamX) <= 14 && Math.abs(y - cy) <= 11) {
        dispatch({ command: "select_clip", clip_id: c.id });
        setInspectorMode("inspector");
        setMediaInspectorTab("transition");
        return;
      }
    }

    const hit = hitTest(x, y);
    if (!hit) {
      dispatch({ command: "select_clip", clip_id: null });
      onScrubPlayhead(xToTime(x), false);
      setDrag({ kind: "scrub" });
      return;
    }

    dispatch({ command: "select_clip", clip_id: hit.clip.id });
    const track = state.tracks.find((t) => t.id === hit.clip.track_id);
    if (track?.locked) return;

    if (hit.edge === "start") {
      setDrag({ kind: "trim_start", clip: hit.clip, startClientX: e.clientX, deltaSec: 0, snapSec: null });
    } else if (hit.edge === "end") {
      setDrag({ kind: "trim_end", clip: hit.clip, startClientX: e.clientX, deltaSec: 0, snapSec: null });
    } else {
      setDrag({
        kind: "move",
        clip: hit.clip,
        startClientX: e.clientX,
        origStartSec: hit.clip.start_sec,
        currentStartSec: hit.clip.start_sec,
        targetTrackId: hit.clip.track_id,
        snapSec: null,
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = getLocalCoords(e.clientX, e.clientY);
    const active = dragRef.current;

    if (!active) {
      const hit = hitTest(x, y);
      if (y < RULER_H) setHoverCursor("ew-resize");
      else if (hit) setHoverCursor(hit.edge === "body" ? "grab" : "col-resize");
      else setHoverCursor("default");
      return;
    }

    if (active.kind === "scrub") {
      onScrubPlayhead(xToTime(x), false);
      return;
    }

    if (active.kind === "move") {
      const dxSec = (e.clientX - active.startClientX) / pxPerSec;
      const rawStart = Math.max(0, active.origStartSec + dxSec);
      const startSnap = snapTime(rawStart, active.clip.id);
      const endSnap = snapTime(rawStart + active.clip.duration_sec, active.clip.id);

      let chosenStart = rawStart;
      let guide: number | null = null;
      if (startSnap.guide !== null) {
        chosenStart = startSnap.snapped;
        guide = startSnap.guide;
      } else if (endSnap.guide !== null) {
        chosenStart = Math.max(0, endSnap.snapped - active.clip.duration_sec);
        guide = endSnap.guide;
      }

      const laneIdx = Math.max(0, Math.min(state.tracks.length - 1, Math.floor((y - RULER_H) / TRACK_H)));
      const candidateTrack = state.tracks[laneIdx];
      const clipAsset =
        active.clip.kind.type === "media"
          ? state.assets.find(
              (a) => a.id === (active.clip.kind as { type: "media"; asset_id: string }).asset_id,
            )
          : undefined;
      const targetTrackId =
        candidateTrack && canMoveClipToTrack(active.clip, candidateTrack, clipAsset)
          ? candidateTrack.id
          : active.targetTrackId;

      setDrag({ ...active, currentStartSec: chosenStart, targetTrackId, snapSec: guide });
      return;
    }

    if (active.kind === "trim_start") {
      const rawDelta = (e.clientX - active.startClientX) / pxPerSec;
      const sn = snapTime(active.clip.start_sec + rawDelta, active.clip.id);
      setDrag({ ...active, deltaSec: sn.snapped - active.clip.start_sec, snapSec: sn.guide });
      return;
    }

    if (active.kind === "trim_end") {
      const rawDelta = (e.clientX - active.startClientX) / pxPerSec;
      const rawEnd = active.clip.start_sec + active.clip.duration_sec + rawDelta;
      const sn = snapTime(rawEnd, active.clip.id);
      setDrag({
        ...active,
        deltaSec: sn.snapped - (active.clip.start_sec + active.clip.duration_sec),
        snapSec: sn.guide,
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const active = dragRef.current;
    if (!active) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (active.kind === "scrub") {
      const { x } = getLocalCoords(e.clientX, e.clientY);
      onScrubPlayhead(xToTime(x), true);
    } else if (active.kind === "move") {
      const movedTime = Math.abs(active.currentStartSec - active.origStartSec) > 0.01;
      const movedTrack = active.targetTrackId !== active.clip.track_id;
      if (movedTime || movedTrack) {
        dispatch({
          command: "move_clip",
          clip_id: active.clip.id,
          start_sec: Math.round(active.currentStartSec * 1000) / 1000,
          ...(movedTrack ? { track_id: active.targetTrackId } : {}),
        });
      }
    } else if (active.kind === "trim_start") {
      if (Math.abs(active.deltaSec) > 0.01) {
        dispatch({
          command: "trim_clip_start",
          clip_id: active.clip.id,
          delta_sec: Math.round(active.deltaSec * 1000) / 1000,
        });
      }
    } else if (active.kind === "trim_end") {
      if (Math.abs(active.deltaSec) > 0.01) {
        dispatch({
          command: "trim_clip_end",
          clip_id: active.clip.id,
          delta_sec: Math.round(active.deltaSec * 1000) / 1000,
        });
      }
    }
    setDrag(null);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = canvasRef.current?.getBoundingClientRect();
      const cursorX = rect ? e.clientX - rect.left : viewportWidth / 2;
      const anchorSec = xToTime(cursorX);
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pxPerSec * factor));
      setZoom(nextZoom);
      setScrollSec(Math.max(0, anchorSec - cursorX / nextZoom));
    } else {
      if (isPlaying) {
        manualScrollWhilePlayingRef.current = true;
      }
      const deltaPx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      setScrollSec((prev) => Math.max(0, Math.min(maxScrollSec, prev + deltaPx / pxPerSec)));
    }
  };

  const fitZoom = () => {
    const maxEnd = state.clips.reduce((acc, c) => Math.max(acc, c.start_sec + c.duration_sec), 10);
    const target = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, (viewportWidth - 48) / Math.max(5, maxEnd)));
    setZoom(target);
    setScrollSec(0);
  };

  const findNearestTransitionSeam = (localX: number, localY: number) => {
    if (!state || localY < RULER_H) return null;
    const laneIdx = Math.floor((localY - RULER_H) / TRACK_H);
    const track = state.tracks[laneIdx];
    if (!track || (track.kind !== "video" && track.kind !== "overlay")) return null;
    let best: { clipId: string; x: number; y: number; dist: number } | null = null;
    const cy = RULER_H + laneIdx * TRACK_H + TRACK_H * 0.5;
    for (const c of state.clips) {
      if (c.track_id !== track.id || c.kind.type !== "media") continue;
      const seamX = timeToX(c.start_sec + c.duration_sec);
      const dist = Math.abs(localX - seamX);
      if (dist <= 64 && (!best || dist < best.dist)) {
        best = { clipId: c.id, x: seamX, y: cy, dist };
      }
    }
    return best ? { clipId: best.clipId, x: best.x, y: best.y } : null;
  };

  const handleDragOverCanvas = (e: React.DragEvent<HTMLCanvasElement>) => {
    const types = Array.from(e.dataTransfer.types || []);
    if (
      !types.includes("application/x-cadence-transition") &&
      !types.includes("application/x-cadence-effect") &&
      !types.includes("application/x-cadence-filter") &&
      !types.includes("application/x-cadence-sfx")
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (types.includes("application/x-cadence-transition")) {
      const { x, y } = getLocalCoords(e.clientX, e.clientY);
      setDropSeam(findNearestTransitionSeam(x, y));
    } else {
      setDropSeam(null);
    }
  };

  const handleDropCanvas = (e: React.DragEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { x, y } = getLocalCoords(e.clientX, e.clientY);
    setDropSeam(null);

    const transRaw = e.dataTransfer.getData("application/x-cadence-transition");
    if (transRaw) {
      try {
        const { id, label } = JSON.parse(transRaw);
        const seam = findNearestTransitionSeam(x, y);
        const hit = seam ? null : hitTest(x, y);
        const targetClipId = seam?.clipId ?? (hit?.clip.kind.type === "media" ? hit.clip.id : null);
        if (!targetClipId) {
          notify("Drop transitions near the cut between two video clips.");
          return;
        }
        dispatch({
          command: "set_clip_transition",
          clip_id: targetClipId,
          transition: { transition_id: id, duration_sec: 0.7, params: {} },
        });
        dispatch({ command: "select_clip", clip_id: targetClipId });
        setInspectorMode("inspector");
        setMediaInspectorTab("transition");
        notify(`Placed ${label} transition at cut`, "success");
      } catch {
        // ignore invalid payload
      }
      return;
    }

    const effRaw = e.dataTransfer.getData("application/x-cadence-effect");
    if (effRaw) {
      try {
        const { id, name } = JSON.parse(effRaw);
        const startSec = Math.max(0, Math.round(xToTime(x) * 100) / 100);
        dispatch({
          command: "add_effect_clip",
          track_id: "track_effect_1",
          effect_id: id,
          name,
          start_sec: startSec,
          duration_sec: 3.0,
          intensity: 0.85,
          params: {},
        });
        notify(`Added ${name} at ${startSec.toFixed(1)}s`, "success");
      } catch {
        // ignore
      }
      return;
    }

    const sfxRaw = e.dataTransfer.getData("application/x-cadence-sfx");
    if (sfxRaw) {
      try {
        const { id, name } = JSON.parse(sfxRaw);
        const startSec = Math.max(0, Math.round(xToTime(x) * 100) / 100);
        addBuiltinSfxToTimeline({
          sfx_id: id,
          start_sec: startSec,
          track_id: "track_audio_1",
          volume: 0.9,
        })
          .then((next) => {
            setEnvelope(next);
            notify(`Added ${name} at ${startSec.toFixed(2)}s`, "success");
          })
          .catch((err) => notify(String(err), "error"));
      } catch {
        // ignore
      }
      return;
    }

    const filtRaw = e.dataTransfer.getData("application/x-cadence-filter");
    if (filtRaw) {
      try {
        const { id, label } = JSON.parse(filtRaw);
        const hit = hitTest(x, y);
        if (!hit || (hit.clip.kind.type !== "media" && hit.clip.kind.type !== "adjustment")) {
          notify("Drop filters directly onto a video, image, or adjustment clip.");
          return;
        }
        dispatch({
          command: "set_clip_color",
          clip_id: hit.clip.id,
          color: { ...hit.clip.color, lut_path: id, lut_intensity: 0.85 },
        });
        dispatch({ command: "select_clip", clip_id: hit.clip.id });
        notify(`Applied ${label} to ${hit.clip.name}`, "success");
      } catch {
        // ignore
      }
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-base)] select-none">
      {/* Timeline Toolbar */}
      <div className="h-9 px-3.5 flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
        <div className="flex items-center gap-2.5 h-full text-xs">
          <div className="h-full flex items-center gap-1.5 border-b-2 border-[var(--accent)] pr-1">
            <span className="font-semibold text-[var(--text-primary)] tracking-[-0.01em]">
              Timeline
            </span>
            <InfoTip
              title="Virtualized 60fps Timeline"
              description="Supports everything from 2-second clips to multi-hour movies at 60fps. Drag the ruler to scrub, scroll to pan, or hold Ctrl + Scroll to zoom around the cursor."
              tip="Click Fit to view the entire timeline at once."
            />
          </div>
          {effectiveBeatMarkers.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBeatMarkers(false)}
              title="Click to hide beat markers"
              className="px-2 py-0.5 rounded-[6px] bg-[var(--lavender-soft)] hover:bg-[var(--lavender)]/25 text-[var(--lavender)] text-[10.5px] font-mono transition-colors"
            >
              {effectiveBeatMarkers.length} beats
            </button>
          )}
          {!showBeatMarkers && (
            <button
              type="button"
              onClick={() => setShowBeatMarkers(true)}
              className="px-2 py-0.5 rounded-[6px] bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] text-[10.5px] font-mono transition-colors"
            >
              Show Beats
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={fitZoom}
            className="h-6 px-2.5 text-[11px] font-medium rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            title="Fit entire sequence into view"
          >
            Fit
          </button>
          <button
            type="button"
            onClick={() => setZoom(pxPerSec / 1.35)}
            className="h-6 w-6 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
            title="Zoom out (Ctrl+-)"
          >
            <MagnifyingGlassMinus size={13} />
          </button>
          <div className="w-24 relative flex items-center h-4">
            <div className="w-full h-[3px] rounded-full bg-[#2C303A] overflow-hidden">
              <div
                className="h-full bg-[var(--accent)]"
                style={{ width: `${zoomToSlider(pxPerSec) / 10}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={1000}
              value={zoomToSlider(pxPerSec)}
              onChange={(e) => setZoom(sliderToZoom(Number(e.target.value)))}
              className="studio-range absolute inset-0 w-full h-full cursor-pointer"
            />
          </div>
          <button
            type="button"
            onClick={() => setZoom(pxPerSec * 1.35)}
            className="h-6 w-6 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
            title="Zoom in (Ctrl+=)"
          >
            <MagnifyingGlassPlus size={13} />
          </button>
          <InfoTip
            title="Logarithmic Timeline Zoom"
            description="Scales smoothly from multi-hour movie overviews down to single-frame precision cuts."
            shortcut="Ctrl + / -"
          />
        </div>
      </div>

      {/* Track Headers + Virtualized Canvas Viewport */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div
          className="shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] overflow-hidden"
          style={{ width: HEADER_W }}
        >
          <div
            className="flex items-center justify-between px-3 text-[10.5px] font-medium text-[var(--text-muted)] border-b border-[var(--border-subtle)]"
            style={{ height: RULER_H }}
          >
            <span>Tracks</span>
            <InfoTip
              title="Track Controls"
              description="Mute silences audio output from a track during preview and export. Lock prevents accidental moves or trims."
              size={11}
            />
          </div>
          {state.tracks.map((tr) => {
            const colors = trackColors(tr.kind);
            return (
              <div
                key={tr.id}
                className="flex items-center justify-between px-2.5 border-b border-[var(--border-subtle)]"
                style={{ height: TRACK_H }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-5 h-5 rounded-[6px] flex items-center justify-center shrink-0"
                    style={{ backgroundColor: `${colors.fill}33`, color: colors.fill }}
                  >
                    {trackIcon(tr.kind)}
                  </span>
                  <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                    {tr.name}
                  </span>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => dispatch({ command: "toggle_track_mute", track_id: tr.id })}
                    className={`p-1 rounded-[6px] transition-colors ${
                      tr.muted
                        ? "bg-[var(--danger)]/15 text-[#F08080]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                    }`}
                    title={tr.muted ? "Unmute track" : "Mute track"}
                  >
                    {tr.muted ? <SpeakerSlash size={13} /> : <SpeakerHigh size={13} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => dispatch({ command: "toggle_track_lock", track_id: tr.id })}
                    className={`p-1 rounded-[6px] transition-colors ${
                      tr.locked
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                    }`}
                    title={tr.locked ? "Unlock track" : "Lock track"}
                  >
                    {tr.locked ? <LockSimple size={13} weight="fill" /> : <LockSimpleOpen size={13} />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Fixed-Viewport Virtualized Canvas + Smooth Horizontal Scrubber Bar */}
        <div
          ref={containerRef}
          onWheel={handleWheel}
          className="flex-1 flex flex-col min-w-0 overflow-hidden relative"
        >
          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            <canvas
              ref={canvasRef}
              style={{
                width: viewportWidth,
                height: canvasHeight,
                cursor: drag ? (drag.kind === "move" ? "grabbing" : "col-resize") : hoverCursor,
                display: "block",
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onDragOver={handleDragOverCanvas}
              onDragLeave={() => setDropSeam(null)}
              onDrop={handleDropCanvas}
            />
          </div>

          {/* Horizontal Scroll Scrubber for Multi-Hour Movies */}
          {maxScrollSec > 0.1 && (
            <div className="h-4 px-2 bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] flex items-center shrink-0">
              <input
                type="range"
                min={0}
                max={maxScrollSec}
                step={Math.max(0.05, maxScrollSec / 500)}
                value={scrollSec}
                onChange={(e) => {
                  if (isPlaying) {
                    manualScrollWhilePlayingRef.current = true;
                  }
                  setScrollSec(parseFloat(e.target.value));
                }}
                className="w-full h-1.5 accent-[var(--accent)] cursor-pointer"
                title="Scroll timeline horizontally"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
