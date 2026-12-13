import React from "react";
import { Keyboard, X } from "@phosphor-icons/react";
import { useStudioStore } from "../store/useStudioStore";

const SHORTCUT_GROUPS = [
  {
    title: "Playback & Navigation",
    items: [
      { keys: "Space", desc: "Play or pause preview" },
      { keys: "J / K / L", desc: "Step back 1s / Pause / Play" },
      { keys: "Left / Right", desc: "Step 1 frame backward or forward" },
      { keys: "Shift + Arrows", desc: "Jump 1 second backward or forward" },
    ],
  },
  {
    title: "Timeline Editing",
    items: [
      { keys: "Ctrl+B or S", desc: "Split selected clip at playhead" },
      { keys: "Ctrl+D", desc: "Duplicate selected clip" },
      { keys: "Delete / Backspace", desc: "Delete selected clip" },
      { keys: "Ctrl + Scroll / +/-", desc: "Zoom timeline in or out" },
    ],
  },
  {
    title: "Project & History",
    items: [
      { keys: "Ctrl+Z", desc: "Undo last edit" },
      { keys: "Ctrl+Y / Ctrl+Shift+Z", desc: "Redo edit" },
      { keys: "Ctrl+S", desc: "Save .cadence project file" },
      { keys: "Ctrl+O", desc: "Open .cadence project file" },
    ],
  },
];

export const ShortcutsModal: React.FC = () => {
  const setShowShortcutsModal = useStudioStore((s) => s.setShowShortcutsModal);

  return (
    <div className="fixed inset-0 z-50 bg-[#07080B]/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[14px] shadow-[0_24px_64px_rgba(0,0,0,0.7)] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-[var(--accent)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setShowShortcutsModal(false)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-[6px] hover:bg-[var(--bg-elevated)] transition-colors"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="space-y-2">
              <h3 className="text-[11px] font-semibold text-[var(--text-muted)]">
                {group.title}
              </h3>
              <div className="space-y-1">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="flex items-center justify-between py-1.5 px-2.5 rounded-[7px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-xs"
                  >
                    <span className="text-[var(--text-secondary)]">{item.desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded-[5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] font-mono text-[10.5px] text-[var(--accent)]">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
