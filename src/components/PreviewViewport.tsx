import React, { useEffect, useRef, useState } from "react";
import {
  CaretLeft,
  CaretRight,
  CopySimple,
  FilmSlate,
  Pause,
  Play,
  Scissors,
  SkipBack,
  Trash,
} from "@phosphor-icons/react";
import { playheadClock } from "../engine/playheadClock";
import { useStudioStore } from "../store/useStudioStore";
import type { AdjustmentMask, MaskGeometry } from "../types";
import { InfoTip } from "./InfoTip";

interface PreviewViewportProps {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  totalDuration: number;
  onScrubPlayhead: (sec: number, commit: boolean) => void;
}

function formatTimecode(sec: number, fps = 30): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const whole = Math.floor(s % 60);
  const frames = Math.floor((s - Math.floor(s)) * fps);
  return `00:${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

export const PreviewViewport: React.FC<PreviewViewportProps> = ({
  canvasRef,
  totalDuration,
  onScrubPlayhead,
}) => {
  const envelope = useStudioStore((s) => s.envelope);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const togglePlaying = useStudioStore((s) => s.togglePlaying);
  const webglError = useStudioStore((s) => s.webglError);
  const activeAdjustmentMaskId = useStudioStore((s) => s.activeAdjustmentMaskId);
  const previewQuality = useStudioStore((s) => s.previewQuality);
  const setPreviewQuality = useStudioStore((s) => s.setPreviewQuality);
  const patchClipOptimistic = useStudioStore((s) => s.patchClipOptimistic);
  const dispatch = useStudioStore((s) => s.dispatch);
  const splitSelectedAtPlayhead = useStudioStore((s) => s.splitSelectedAtPlayhead);
  const setAspectPreset = useStudioStore((s) => s.setAspectPreset);
  const importMedia = useStudioStore((s) => s.importMedia);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);
  const fps = envelope?.state.settings.fps || 30;

  useEffect(() => {
    const updateDom = (sec: number) => {
      if (timecodeRef.current) {
        timecodeRef.current.textContent = formatTimecode(sec, fps);
      }
    };
    updateDom(playheadClock.getTime());
    return playheadClock.subscribe(updateDom);
  }, [fps]);

  const [maskDrag, setMaskDrag] = useState<{
    clipId: string;
    maskId: string;
    mode: "center" | "rx" | "ry" | "rotate" | "start" | "end" | "move_linear";
    startPointer: { x: number; y: number };
    origGeom: MaskGeometry;
  } | null>(null);

  useEffect(() => {
    if (!maskDrag) return;
    const onMove = (e: PointerEvent) => {
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const dx = nx - maskDrag.startPointer.x;
      const dy = ny - maskDrag.startPointer.y;
      const aspect = rect.width / Math.max(1, rect.height);

      let nextGeom: MaskGeometry = maskDrag.origGeom;
      if (maskDrag.origGeom.kind === "radial_gradient") {
        const g = maskDrag.origGeom;
        if (maskDrag.mode === "center") {
          nextGeom = {
            ...g,
            center_x: Math.max(-0.5, Math.min(1.5, g.center_x + dx)),
            center_y: Math.max(-0.5, Math.min(1.5, g.center_y + dy)),
          };
        } else if (maskDrag.mode === "rx" || maskDrag.mode === "ry") {
          const rad = (g.rotation_deg * Math.PI) / 180;
          const vx = (nx - g.center_x) * aspect;
          const vy = ny - g.center_y;
          const lx = vx * Math.cos(rad) + vy * Math.sin(rad);
          const ly = -vx * Math.sin(rad) + vy * Math.cos(rad);
          nextGeom =
            maskDrag.mode === "rx"
              ? { ...g, radius_x: Math.max(0.03, Math.min(1.5, Math.abs(lx) / aspect)) }
              : { ...g, radius_y: Math.max(0.03, Math.min(1.5, Math.abs(ly))) };
        } else if (maskDrag.mode === "rotate") {
          const vx = (nx - g.center_x) * aspect;
          const vy = ny - g.center_y;
          const deg = (Math.atan2(vy, vx) * 180) / Math.PI + 90;
          nextGeom = { ...g, rotation_deg: Math.round(deg * 10) / 10 };
        }
      } else if (maskDrag.origGeom.kind === "linear_gradient") {
        const g = maskDrag.origGeom;
        if (maskDrag.mode === "start") {
          nextGeom = {
            ...g,
            start_x: Math.max(-0.5, Math.min(1.5, g.start_x + dx)),
            start_y: Math.max(-0.5, Math.min(1.5, g.start_y + dy)),
          };
        } else if (maskDrag.mode === "end") {
          nextGeom = {
            ...g,
            end_x: Math.max(-0.5, Math.min(1.5, g.end_x + dx)),
            end_y: Math.max(-0.5, Math.min(1.5, g.end_y + dy)),
          };
        } else if (maskDrag.mode === "move_linear") {
          nextGeom = {
            ...g,
            start_x: Math.max(-0.5, Math.min(1.5, g.start_x + dx)),
            start_y: Math.max(-0.5, Math.min(1.5, g.start_y + dy)),
            end_x: Math.max(-0.5, Math.min(1.5, g.end_x + dx)),
            end_y: Math.max(-0.5, Math.min(1.5, g.end_y + dy)),
          };
        }
      }

      patchClipOptimistic(maskDrag.clipId, (c) => ({
        ...c,
        adjustment_masks: (c.adjustment_masks || []).map((m) =>
          m.id === maskDrag.maskId ? { ...m, geometry: nextGeom } : m,
        ),
      }));
    };

    const onUp = () => {
      const latestClip = useStudioStore
        .getState()
        .envelope?.state.clips.find((c) => c.id === maskDrag.clipId);
      const latestMask = latestClip?.adjustment_masks?.find((m) => m.id === maskDrag.maskId);
      const finalGeom = latestMask?.geometry;
      setMaskDrag(null);
      if (finalGeom) {
        dispatch({
          command: "update_adjustment_mask",
          clip_id: maskDrag.clipId,
          mask_id: maskDrag.maskId,
          geometry: finalGeom,
        });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [maskDrag, patchClipOptimistic, dispatch]);

  if (!envelope) return null;
  const { state } = envelope;
  const selectedClip = state.selected_clip_id
    ? state.clips.find((c) => c.id === state.selected_clip_id) ?? null
    : null;
  const activeMask: AdjustmentMask | null =
    selectedClip && activeAdjustmentMaskId
      ? (selectedClip.adjustment_masks || []).find((m) => m.id === activeAdjustmentMaskId) ?? null
      : null;
  const frameStep = 1 / (state.settings.fps || 30);
  const aspect = state.settings.width / Math.max(1, state.settings.height);
  const vbH = 1000;
  const vbW = Math.round(1000 * aspect);

  const startMaskHandleDrag = (
    e: React.PointerEvent,
    mode: "center" | "rx" | "ry" | "rotate" | "start" | "end" | "move_linear",
    geom: MaskGeometry,
  ) => {
    if (!selectedClip || !activeMask || !stageRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = stageRef.current.getBoundingClientRect();
    setMaskDrag({
      clipId: selectedClip.id,
      maskId: activeMask.id,
      mode,
      startPointer: {
        x: (e.clientX - rect.left) / Math.max(1, rect.width),
        y: (e.clientY - rect.top) / Math.max(1, rect.height),
      },
      origGeom: geom,
    });
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-[var(--bg-void)] select-none">
      {/* Matte Monitor Stage with Soft Rounded Frame */}
      <div className="flex-1 studio-stage-bg flex items-center justify-center p-5 min-h-0 relative overflow-hidden">
        {webglError ? (
          <div className="max-w-sm rounded-[10px] bg-[var(--danger)]/10 border border-[var(--danger)]/35 px-4 py-3 text-xs text-red-200">
            {webglError}
          </div>
        ) : (
          <div
            ref={stageRef}
            className="relative max-w-full max-h-full rounded-[10px] overflow-hidden border border-white/[0.08] bg-[#060608] shadow-[0_20px_54px_rgba(0,0,0,0.65)]"
            style={{
              aspectRatio: `${state.settings.width} / ${state.settings.height}`,
              height: state.settings.height > state.settings.width ? "100%" : "auto",
              width: state.settings.height > state.settings.width ? "auto" : "100%",
            }}
          >
            <canvas ref={canvasRef} className="w-full h-full block" />

            {/* Lightroom Mobile Interactive SVG Mask Handles */}
            {selectedClip &&
              activeMask &&
              activeMask.enabled &&
              (activeMask.geometry.kind === "radial_gradient" ||
                activeMask.geometry.kind === "linear_gradient") && (
                <svg
                  viewBox={`0 0 ${vbW} ${vbH}`}
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                >
                  {activeMask.geometry.kind === "radial_gradient" &&
                    (() => {
                      const g = activeMask.geometry;
                      const cx = g.center_x * vbW;
                      const cy = g.center_y * vbH;
                      const rx = Math.max(20, g.radius_x * vbW);
                      const ry = Math.max(20, g.radius_y * vbH);
                      const innerScale = Math.max(0.05, 1 - g.feather);
                      return (
                        <g transform={`rotate(${g.rotation_deg} ${cx} ${cy})`}>
                          <ellipse
                            cx={cx}
                            cy={cy}
                            rx={rx}
                            ry={ry}
                            fill="none"
                            stroke="rgba(255,255,255,0.85)"
                            strokeWidth={2.2}
                            strokeDasharray="8 6"
                          />
                          <ellipse
                            cx={cx}
                            cy={cy}
                            rx={rx * innerScale}
                            ry={ry * innerScale}
                            fill="none"
                            stroke="rgba(255,255,255,0.45)"
                            strokeWidth={1.5}
                          />
                          <line
                            x1={cx}
                            y1={cy - ry}
                            x2={cx}
                            y2={cy - ry - 38}
                            stroke="rgba(255,255,255,0.75)"
                            strokeWidth={2}
                          />
                          <circle
                            cx={cx}
                            cy={cy - ry - 38}
                            r={11}
                            fill="#181922"
                            stroke="#FFFFFF"
                            strokeWidth={2.5}
                            className="pointer-events-auto cursor-grab"
                            onPointerDown={(e) => startMaskHandleDrag(e, "rotate", g)}
                          />
                          <circle
                            cx={cx + rx}
                            cy={cy}
                            r={10}
                            fill="#181922"
                            stroke="#FFFFFF"
                            strokeWidth={2.5}
                            className="pointer-events-auto cursor-ew-resize"
                            onPointerDown={(e) => startMaskHandleDrag(e, "rx", g)}
                          />
                          <circle
                            cx={cx}
                            cy={cy + ry}
                            r={10}
                            fill="#181922"
                            stroke="#FFFFFF"
                            strokeWidth={2.5}
                            className="pointer-events-auto cursor-ns-resize"
                            onPointerDown={(e) => startMaskHandleDrag(e, "ry", g)}
                          />
                          <circle
                            cx={cx}
                            cy={cy}
                            r={13}
                            fill="rgba(229,34,62,0.9)"
                            stroke="#FFFFFF"
                            strokeWidth={3}
                            className="pointer-events-auto cursor-move"
                            onPointerDown={(e) => startMaskHandleDrag(e, "center", g)}
                          />
                        </g>
                      );
                    })()}
                  {activeMask.geometry.kind === "linear_gradient" &&
                    (() => {
                      const g = activeMask.geometry;
                      const x1 = g.start_x * vbW;
                      const y1 = g.start_y * vbH;
                      const x2 = g.end_x * vbW;
                      const y2 = g.end_y * vbH;
                      const mx = (x1 + x2) / 2;
                      const my = (y1 + y2) / 2;
                      const dx = x2 - x1;
                      const dy = y2 - y1;
                      const len = Math.max(1, Math.hypot(dx, dy));
                      const nx = (-dy / len) * vbW;
                      const ny = (dx / len) * vbW;
                      return (
                        <g>
                          <line
                            x1={mx - nx}
                            y1={my - ny}
                            x2={mx + nx}
                            y2={my + ny}
                            stroke="rgba(255,255,255,0.4)"
                            strokeWidth={1.8}
                            strokeDasharray="8 6"
                          />
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke="rgba(255,255,255,0.85)"
                            strokeWidth={2.2}
                          />
                          <circle
                            cx={x1}
                            cy={y1}
                            r={12}
                            fill="rgba(229,34,62,0.9)"
                            stroke="#FFFFFF"
                            strokeWidth={2.5}
                            className="pointer-events-auto cursor-grab"
                            onPointerDown={(e) => startMaskHandleDrag(e, "start", g)}
                          />
                          <circle
                            cx={mx}
                            cy={my}
                            r={10}
                            fill="#181922"
                            stroke="#FFFFFF"
                            strokeWidth={2.5}
                            className="pointer-events-auto cursor-move"
                            onPointerDown={(e) => startMaskHandleDrag(e, "move_linear", g)}
                          />
                          <circle
                            cx={x2}
                            cy={y2}
                            r={12}
                            fill="#181922"
                            stroke="#FFFFFF"
                            strokeWidth={2.5}
                            className="pointer-events-auto cursor-grab"
                            onPointerDown={(e) => startMaskHandleDrag(e, "end", g)}
                          />
                        </g>
                      );
                    })()}
                </svg>
              )}

            {state.clips.length === 0 && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#121318]">
                <div className="w-11 h-11 rounded-[12px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center mb-3">
                  <FilmSlate size={22} className="text-[var(--lavender)]" />
                </div>
                <h2 className="text-[13px] font-medium text-[var(--text-primary)]">
                  Ready to edit
                </h2>
                <p className="text-[11.5px] text-[var(--text-muted)] max-w-[280px] mt-1 leading-relaxed">
                  Import videos, photos, or audio into Project Media, or connect an AI agent via MCP.
                </p>
                <button
                  type="button"
                  onClick={importMedia}
                  className="mt-4 h-8 px-4 rounded-[9px] bg-[var(--cta-bg)] hover:bg-[var(--cta-hover)] text-[var(--cta-ink)] text-xs font-semibold transition-colors"
                >
                  Import Media
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Rounded Studio Transport Bar */}
      <div className="h-12 px-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 shrink-0">
        {/* Left: Edit Tools */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={splitSelectedAtPlayhead}
              disabled={!selectedClip}
              className="h-8 px-3 rounded-[8px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-25 border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-primary)] flex items-center gap-1.5 transition-colors"
              title="Split selected clip at playhead (Ctrl+B or S)"
            >
              <Scissors size={14} />
              <span>Split</span>
            </button>
            <InfoTip
              title="Split Clip"
              description="Cuts the selected clip into two independent pieces at the playhead position."
              shortcut="Ctrl+B / S"
              size={12}
            />
          </div>

          <button
            type="button"
            onClick={() =>
              selectedClip && dispatch({ command: "duplicate_clip", clip_id: selectedClip.id })
            }
            disabled={!selectedClip}
            className="h-8 w-8 rounded-[8px] hover:bg-[var(--bg-elevated)] disabled:opacity-25 text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
            title="Duplicate clip (Ctrl+D)"
          >
            <CopySimple size={15} />
          </button>

          <button
            type="button"
            onClick={() =>
              selectedClip && dispatch({ command: "delete_clip", clip_id: selectedClip.id })
            }
            disabled={!selectedClip}
            className="h-8 w-8 rounded-[8px] hover:bg-[var(--danger)]/15 disabled:opacity-25 text-[var(--text-secondary)] hover:text-red-300 flex items-center justify-center transition-colors"
            title="Delete clip (Del)"
          >
            <Trash size={15} />
          </button>
        </div>

        {/* Center: Mint Green Play Button + Rounded Timecode */}
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onScrubPlayhead(0, true)}
              className="w-8 h-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
              title="Jump to start"
            >
              <SkipBack size={14} weight="fill" />
            </button>
            <button
              type="button"
              onClick={() => onScrubPlayhead(Math.max(0, playheadClock.getTime() - frameStep), true)}
              className="w-8 h-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
              title="Previous frame (Left Arrow)"
            >
              <CaretLeft size={14} weight="bold" />
            </button>

            <button
              type="button"
              onClick={togglePlaying}
              className="mx-1 w-10 h-8 rounded-[9px] bg-[var(--cta-bg)] hover:bg-[var(--cta-hover)] text-[var(--cta-ink)] flex items-center justify-center transition-colors"
              title="Play / Pause (Space)"
            >
              {isPlaying ? (
                <Pause size={15} weight="fill" />
              ) : (
                <Play size={15} weight="fill" className="translate-x-[0.5px]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onScrubPlayhead(playheadClock.getTime() + frameStep, true)}
              className="w-8 h-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
              title="Next frame (Right Arrow)"
            >
              <CaretRight size={14} weight="bold" />
            </button>
          </div>

          <div className="px-2.5 py-1 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)] font-mono text-[11px] tabular-nums flex items-center gap-1.5">
            <span ref={timecodeRef} className="text-[var(--text-primary)]">
              {formatTimecode(playheadClock.getTime(), state.settings.fps)}
            </span>
            <span className="text-[var(--text-muted)]">/</span>
            <span className="text-[var(--text-muted)]">
              {formatTimecode(totalDuration, state.settings.fps)}
            </span>
          </div>
        </div>

        {/* Right: Preview Quality + Rounded Aspect Ratio Pills */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPreviewQuality(previewQuality === "full" ? "proxy" : "full")}
            title={
              previewQuality === "full"
                ? "Full Native Source Quality (16-bit GPU). Click to switch to fast Proxy mode."
                : "Fast 720p Scrub Proxy mode. Click to switch to Full Native Quality."
            }
            className={`px-2 py-1 rounded-[7px] text-[10.5px] font-mono font-medium border transition-colors ${
              previewQuality === "full"
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {previewQuality === "full" ? "Full HD" : "Proxy"}
          </button>

          <div className="flex items-center bg-[var(--bg-base)] p-0.5 rounded-[8px] border border-[var(--border-subtle)]">
            {[
              { label: "16:9", w: 1920, h: 1080 },
              { label: "9:16", w: 1080, h: 1920 },
              { label: "1:1", w: 1080, h: 1080 },
            ].map((ar) => {
              const active = state.settings.width === ar.w && state.settings.height === ar.h;
              return (
                <button
                  key={ar.label}
                  type="button"
                  onClick={() => setAspectPreset(ar.w, ar.h)}
                  className={`px-2 py-1 rounded-[6px] text-[10.5px] font-mono font-medium transition-colors ${
                    active
                      ? "bg-[var(--bg-elevated)] text-[var(--accent)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                >
                  {ar.label}
                </button>
              );
            })}
          </div>
          <InfoTip
            title="Canvas Aspect Ratio"
            description="Switch between widescreen (16:9), vertical (9:16), and square (1:1) framing."
            size={12}
          />
        </div>
      </div>
    </main>
  );
};
