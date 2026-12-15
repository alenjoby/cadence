import React, { useRef, useState } from "react";
import { CheckCircle, Export, FolderOpen, X } from "@phosphor-icons/react";
import { pickSaveMp4Path } from "../api";
import { runUnifiedExport, type ExportProgress } from "../engine/exporter";
import type { MediaPool } from "../engine/mediaPool";
import { useStudioStore } from "../store/useStudioStore";
import type { FinishExportResponse } from "../types";
import { InfoTip } from "./InfoTip";
import { StudioSlider } from "./StudioSlider";

interface ExportModalProps {
  mediaPool: MediaPool;
}

const RESOLUTIONS = [
  { label: "720p HD (1280×720)", width: 1280, height: 720 },
  { label: "1080p Full HD (1920×1080)", width: 1920, height: 1080 },
  { label: "1080×1920 Vertical (9:16)", width: 1080, height: 1920 },
  { label: "4K UHD (3840×2160)", width: 3840, height: 2160 },
];

export const ExportModal: React.FC<ExportModalProps> = ({ mediaPool }) => {
  const envelope = useStudioStore((s) => s.envelope);
  const setShowExportModal = useStudioStore((s) => s.setShowExportModal);

  const state = envelope?.state;
  const defaultResIdx =
    state?.settings.width === 1280
      ? 0
      : state?.settings.width === 3840
        ? 3
        : state?.settings.height === 1920 && state?.settings.width === 1080
          ? 2
          : 1;

  const [resIdx, setResIdx] = useState(defaultResIdx);
  const [fps, setFps] = useState(Math.round(state?.settings.fps ?? 30));
  const [crf, setCrf] = useState(18);
  const [outputPath, setOutputPath] = useState<string>(
    `${(state?.name || "cadence_export").replace(/[^a-zA-Z0-9_-]+/g, "_")}.mp4`,
  );
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<FinishExportResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!state) return null;
  const res = RESOLUTIONS[resIdx];

  const handleChoosePath = async () => {
    const chosen = await pickSaveMp4Path(outputPath);
    if (chosen) setOutputPath(chosen);
  };

  const handleStart = async () => {
    setError(null);
    setResult(null);

    let targetPath = outputPath.trim();
    if (!targetPath || (!targetPath.includes("\\") && !targetPath.includes("/"))) {
      const picked = await pickSaveMp4Path(targetPath || "cadence_export.mp4");
      if (!picked) return;
      targetPath = picked;
      setOutputPath(picked);
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setProgress({ frame: 0, totalFrames: 1, percent: 0, elapsedSec: 0 });

    try {
      const done = await runUnifiedExport(
        state,
        mediaPool,
        {
          outputPath: targetPath,
          width: res.width,
          height: res.height,
          fps,
          crf,
        },
        controller.signal,
        (p) => setProgress(p),
      );
      setResult(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    if (running && abortRef.current) {
      abortRef.current.abort();
    } else {
      setShowExportModal(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#07080B]/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[14px] shadow-[0_24px_64px_rgba(0,0,0,0.7)] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Export size={16} className="text-[var(--accent)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              Export MP4
            </h2>
            <InfoTip
              title="1:1 Unified GPU Export"
              description="Renders every frame through the exact same WebGL2 shaders used in your preview and pipes raw RGBA directly into FFmpeg with multi-track AAC audio."
            />
          </div>
          {!running && (
            <button
              type="button"
              onClick={() => setShowExportModal(false)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-[6px] hover:bg-[var(--bg-elevated)] transition-colors"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          <div className="space-y-1.5">
            <label className="text-[11.5px] text-[var(--text-secondary)]">Destination File</label>
            <div className="flex gap-2">
              <input
                type="text"
                disabled={running}
                value={outputPath}
                onChange={(e) => setOutputPath(e.target.value)}
                className="flex-1 h-8 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
              />
              <button
                type="button"
                disabled={running}
                onClick={handleChoosePath}
                className="h-8 px-3 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] flex items-center gap-1.5 transition-colors"
              >
                <FolderOpen size={14} className="text-[var(--accent)]" /> Browse
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <label className="text-[11.5px] text-[var(--text-secondary)]">Resolution</label>
                <InfoTip
                  title="Output Resolution"
                  description="Final pixel dimensions. Sources are rendered from full-resolution originals, not scrub proxies."
                  size={12}
                />
              </div>
              <select
                disabled={running}
                value={resIdx}
                onChange={(e) => setResIdx(Number(e.target.value))}
                className="w-full h-8 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
              >
                {RESOLUTIONS.map((r, i) => (
                  <option key={r.label} value={i}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <label className="text-[11.5px] text-[var(--text-secondary)]">Frame Rate</label>
                <InfoTip
                  title="Frame Rate (FPS)"
                  description="24fps gives cinema cadence, 30fps is standard web video, 60fps produces ultra-smooth motion."
                  size={12}
                />
              </div>
              <select
                disabled={running}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full h-8 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
              >
                {[24, 30, 60].map((v) => (
                  <option key={v} value={v}>
                    {v} fps
                  </option>
                ))}
              </select>
            </div>
          </div>

          <StudioSlider
            label={`Compression Quality (${crf <= 17 ? "Master" : crf <= 21 ? "High" : "Compact"})`}
            info="H.264 Constant Rate Factor (CRF). Lower values preserve more fine film grain and detail at larger file sizes; 18 is visually lossless for most footage."
            value={crf}
            defaultValue={18}
            min={14}
            max={26}
            step={1}
            suffix=" CRF"
            onChange={(v) => !running && setCrf(Math.round(v))}
          />

          {progress && running && (
            <div className="space-y-2 pt-1">
              <div className="flex justify-between text-xs">
                <span className="text-[var(--text-secondary)]">
                  Encoding frame {progress.frame} / {progress.totalFrames}
                </span>
                <span className="font-mono tabular-nums text-[var(--accent)]">
                  {progress.percent}%
                </span>
              </div>
              <div className="w-full h-1.5 bg-[var(--bg-base)] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--accent)] transition-all duration-100"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}

          {result && (
            <div className="p-3 rounded-[9px] bg-[#46B881]/10 border border-[#46B881]/35 flex items-start gap-2.5 text-xs">
              <CheckCircle size={17} weight="fill" className="text-[#46B881] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-[#8CE0B5] font-medium">Render complete</div>
                <div className="text-[var(--text-primary)] truncate mt-0.5">{result.output_path}</div>
                <div className="text-[var(--text-secondary)] mt-0.5 font-mono tabular-nums">
                  {(result.size_bytes / (1024 * 1024)).toFixed(2)} MB · {result.frames_written} frames
                  {result.encoder ? ` · ${result.encoder}` : ""}
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-[9px] bg-[var(--danger)]/10 border border-[var(--danger)]/35 text-xs text-red-200">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] flex justify-end gap-2 bg-[var(--bg-base)]/60">
          <button
            type="button"
            onClick={handleCancel}
            className="h-8 px-3.5 rounded-[9px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] transition-colors"
          >
            {running ? "Cancel Render" : "Close"}
          </button>
          {!running && (
            <button
              type="button"
              onClick={handleStart}
              disabled={state.clips.length === 0}
              className="h-8 px-4 rounded-[9px] bg-[var(--cta-bg)] hover:bg-[var(--cta-hover)] disabled:opacity-40 text-[var(--cta-ink)] text-xs font-semibold transition-colors"
            >
              Export MP4
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
