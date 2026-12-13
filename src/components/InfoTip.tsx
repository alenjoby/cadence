import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "@phosphor-icons/react";

export interface InfoTipProps {
  title: string;
  description: string;
  shortcut?: string;
  tip?: string;
  size?: number;
  className?: string;
}

/**
 * Unobtrusive studio `i` help icon that reveals a portal-mounted, viewport-clamped
 * explanation popover on hover, click, or keyboard focus. Never clips inside scroll panels.
 */
export const InfoTip: React.FC<InfoTipProps> = ({
  title,
  description,
  shortcut,
  tip,
  size = 13,
  className = "",
}) => {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: "top" | "bottom" }>({
    top: 0,
    left: 0,
    placement: "top",
  });

  const updatePosition = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popW = 248;
    const popH = 120;
    const margin = 10;

    let left = rect.left + rect.width / 2 - popW / 2;
    left = Math.max(margin, Math.min(window.innerWidth - popW - margin, left));

    const spaceAbove = rect.top;
    const placement: "top" | "bottom" = spaceAbove > popH + 16 ? "top" : "bottom";
    const top = placement === "top" ? rect.top - 8 : rect.bottom + 8;

    setCoords({ top, left, placement });
  }, []);

  useEffect(() => {
    if (!open && !pinned) return;
    updatePosition();
    const onScrollOrResize = () => updatePosition();
    const onDocDown = (e: MouseEvent) => {
      if (btnRef.current && !btnRef.current.contains(e.target as Node)) {
        setPinned(false);
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setOpen(false);
      }
    };
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, pinned, updatePosition]);

  const isVisible = open || pinned;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={`Info about ${title}`}
        onClick={(e) => {
          e.stopPropagation();
          updatePosition();
          setPinned((p) => !p);
        }}
        onMouseEnter={() => {
          updatePosition();
          setOpen(true);
        }}
        onMouseLeave={() => {
          if (!pinned) setOpen(false);
        }}
        onFocus={() => {
          updatePosition();
          setOpen(true);
        }}
        onBlur={() => {
          if (!pinned) setOpen(false);
        }}
        className={`inline-flex items-center justify-center rounded-full text-[var(--text-muted)] opacity-60 hover:opacity-100 hover:text-[var(--accent)] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] transition-all duration-150 shrink-0 ${className}`}
      >
        <Info size={size} weight={isVisible ? "fill" : "regular"} />
      </button>

      {isVisible &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: "fixed",
              left: coords.left,
              top: coords.top,
              transform: coords.placement === "top" ? "translateY(-100%)" : "translateY(0)",
              width: 248,
              zIndex: 90,
            }}
            className="pointer-events-none rounded-[10px] bg-[#21232A]/95 backdrop-blur-md border border-[var(--border-strong)] shadow-[0_14px_34px_rgba(0,0,0,0.6)] p-3 text-left"
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)] tracking-[-0.01em]">
                {title}
              </span>
              {shortcut && (
                <kbd className="px-1.5 py-0.5 rounded-[5px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[9.5px] font-mono text-[var(--accent)] shrink-0">
                  {shortcut}
                </kbd>
              )}
            </div>
            <p className="text-[11px] leading-[1.45] text-[var(--text-secondary)]">
              {description}
            </p>
            {tip && (
              <p className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)] text-[10.5px] leading-[1.4] text-[var(--accent)]/90">
                {tip}
              </p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
};
