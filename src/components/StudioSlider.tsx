import React, { useRef } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { InfoTip } from "./InfoTip";

interface StudioSliderProps {
  label: string;
  info: string;
  tip?: string;
  value: number;
  defaultValue?: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  bipolar?: boolean;
  trackGradient?: string;
  onChange: (val: number) => void;
  onPreviewChange?: (val: number) => void;
}

/**
 * Rounded precision NLE slider matching the reference design:
 * optional color-spectrum gradient track (e.g. Temperature blue->amber, Tint green->magenta),
 * rounded numeric pill readout, inline reset arrow, and `i` info popover.
 */
export const StudioSlider: React.FC<StudioSliderProps> = ({
  label,
  info,
  tip,
  value,
  defaultValue = 0,
  min,
  max,
  step,
  suffix = "",
  bipolar = false,
  trackGradient,
  onChange,
  onPreviewChange,
}) => {
  const draggingRef = useRef(false);
  const draftRef = useRef(value);
  const span = Math.max(0.0001, max - min);
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));
  const zeroPct = Math.max(0, Math.min(100, ((0 - min) / span) * 100));

  const fillLeft = bipolar ? Math.min(pct, zeroPct) : 0;
  const fillWidth = bipolar ? Math.abs(pct - zeroPct) : pct;
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const isModified = Math.abs(value - defaultValue) > step * 0.4;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            onDoubleClick={() => onChange(defaultValue)}
            className={`text-[11.5px] select-none truncate transition-colors ${
              isModified ? "text-[var(--text-primary)] font-medium" : "text-[var(--text-secondary)]"
            }`}
          >
            {label}
          </span>
          <InfoTip title={label} description={info} tip={tip ?? "Click the reset icon to restore default."} size={12} />
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span
            onDoubleClick={() => onChange(defaultValue)}
            className={`font-mono text-[10.5px] tabular-nums px-2 py-0.5 rounded-[6px] border transition-colors ${
              isModified
                ? "bg-[var(--bg-base)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
            }`}
          >
            {value > 0 && bipolar ? "+" : ""}
            {value.toFixed(decimals)}
            {suffix}
          </span>
          <button
            type="button"
            disabled={!isModified}
            onClick={() => onChange(defaultValue)}
            title={`Reset ${label}`}
            className="w-5 h-5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-20 transition-colors"
          >
            <ArrowCounterClockwise size={11} />
          </button>
        </div>
      </div>

      <div className="relative h-4 flex items-center">
        <div
          className="w-full h-[4px] rounded-full bg-[#2C303A] relative overflow-hidden"
          style={trackGradient ? { background: trackGradient } : undefined}
        >
          {bipolar && !trackGradient && (
            <div
              className="absolute top-0 bottom-0 w-[1px] bg-white/25"
              style={{ left: `${zeroPct}%` }}
            />
          )}
          {!trackGradient && (
            <div
              className="absolute top-0 bottom-0 rounded-full bg-[var(--accent)]"
              style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
            />
          )}
        </div>

        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onDoubleClick={() => {
            draggingRef.current = false;
            onChange(defaultValue);
          }}
          onPointerDown={() => {
            draggingRef.current = true;
            draftRef.current = value;
          }}
          onChange={(e) => {
            const next = parseFloat(e.target.value);
            draftRef.current = next;
            if (onPreviewChange && draggingRef.current) {
              onPreviewChange(next);
            } else {
              onChange(next);
            }
          }}
          onPointerUp={() => {
            if (draggingRef.current) {
              draggingRef.current = false;
              if (onPreviewChange) onChange(draftRef.current);
            }
          }}
          onPointerCancel={() => {
            if (draggingRef.current) {
              draggingRef.current = false;
              if (onPreviewChange) onChange(draftRef.current);
            }
          }}
          className="studio-range absolute inset-0 w-full h-full cursor-pointer"
        />
      </div>
    </div>
  );
};
