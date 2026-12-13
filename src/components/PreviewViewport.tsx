import React from "react";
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
import { useStudioStore } from "../store/useStudioStore";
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
  const localPlayhead = useStudioStore((s) => s.localPlayhead);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const togglePlaying = useStudioStore((s) => s.togglePlaying);
  const webglError = useStudioStore((s) => s.webglError);
  const dispatch = useStudioStore((s) => s.dispatch);
  const splitSelectedAtPlayhead = useStudioStore((s) => s.splitSelectedAtPlayhead);
  const setAspectPreset = useStudioStore((s) => s.setAspectPreset);
  const importMedia = useStudioStore((s) => s.importMedia);

  if (!envelope) return null;
  const { state } = envelope;
  const selectedClip = state.selected_clip_id
    ? state.clips.find((c) => c.id === state.selected_clip_id) ?? null
    : null;
  const frameStep = 1 / (state.settings.fps || 30);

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
            className="relative max-w-full max-h-full rounded-[10px] overflow-hidden border border-white/[0.08] bg-[#060608] shadow-[0_20px_54px_rgba(0,0,0,0.65)]"
            style={{
              aspectRatio: `${state.settings.width} / ${state.settings.height}`,
              height: state.settings.height > state.settings.width ? "100%" : "auto",
              width: state.settings.height > state.settings.width ? "auto" : "100%",
            }}
          >
            <canvas ref={canvasRef} className="w-full h-full block" />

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
              onClick={() => onScrubPlayhead(Math.max(0, localPlayhead - frameStep), true)}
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
              onClick={() => onScrubPlayhead(localPlayhead + frameStep, true)}
              className="w-8 h-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
              title="Next frame (Right Arrow)"
            >
              <CaretRight size={14} weight="bold" />
            </button>
          </div>

          <div className="px-2.5 py-1 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)] font-mono text-[11px] tabular-nums flex items-center gap-1.5">
            <span className="text-[var(--text-primary)]">
              {formatTimecode(localPlayhead, state.settings.fps)}
            </span>
            <span className="text-[var(--text-muted)]">/</span>
            <span className="text-[var(--text-muted)]">
              {formatTimecode(totalDuration, state.settings.fps)}
            </span>
          </div>
        </div>

        {/* Right: Rounded Aspect Ratio Pills */}
        <div className="flex items-center gap-1.5">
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
