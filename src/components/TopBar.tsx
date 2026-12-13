import React, { useState } from "react";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ChatCircleDots,
  Export,
  FloppyDisk,
  FolderOpen,
  Keyboard,
  PencilSimple,
  TerminalWindow,
} from "@phosphor-icons/react";
import { useStudioStore } from "../store/useStudioStore";
import { InfoTip } from "./InfoTip";

export const TopBar: React.FC = () => {
  const envelope = useStudioStore((s) => s.envelope);
  const dispatch = useStudioStore((s) => s.dispatch);
  const saveProject = useStudioStore((s) => s.saveProject);
  const openProject = useStudioStore((s) => s.openProject);
  const setIsPlaying = useStudioStore((s) => s.setIsPlaying);
  const setShowExportModal = useStudioStore((s) => s.setShowExportModal);
  const setShowAiModal = useStudioStore((s) => s.setShowAiModal);
  const setShowShortcutsModal = useStudioStore((s) => s.setShowShortcutsModal);
  const inspectorMode = useStudioStore((s) => s.inspectorMode);
  const setInspectorMode = useStudioStore((s) => s.setInspectorMode);

  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");

  if (!envelope) return null;
  const { state } = envelope;

  const commitName = () => {
    setEditingName(false);
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== state.name) {
      dispatch({ command: "rename_project", name: trimmed });
    }
  };

  return (
    <header className="h-12 px-3.5 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-4 shrink-0 select-none">
      {/* Left: Brand + Project Name + Format Pills */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-[8px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center">
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
              <path
                d="M16.5 6.8A6.5 6.5 0 1 0 16.5 17.2"
                stroke="#A89EE8"
                strokeWidth="2.3"
                strokeLinecap="round"
              />
              <polygon points="12.5,8.8 18.5,12 12.5,15.2" fill="#A7E8B5" />
            </svg>
          </div>
          <span className="font-semibold tracking-[-0.02em] text-[13.5px] text-[var(--text-primary)]">
            Cadence
          </span>
        </div>

        <span className="text-[var(--text-muted)]/40 text-xs">|</span>

        {editingName ? (
          <input
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitName();
              if (e.key === "Escape") setEditingName(false);
            }}
            className="bg-[var(--bg-base)] border border-[var(--accent-border)] rounded-[7px] px-2.5 py-0.5 text-xs text-[var(--text-primary)] w-40 focus:outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftName(state.name);
              setEditingName(true);
            }}
            className="group flex items-center gap-1.5 px-2 py-1 rounded-[7px] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] truncate max-w-[180px] transition-colors"
            title="Click to rename project"
          >
            <span className="truncate">{state.name}</span>
            <PencilSimple
              size={11}
              className="text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
            />
          </button>
        )}

        <div className="hidden md:flex items-center gap-1.5">
          <span className="px-2 py-1 rounded-[7px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[10.5px] font-mono tabular-nums text-[var(--text-secondary)]">
            {state.settings.width}×{state.settings.height}
          </span>
          <span className="px-2 py-1 rounded-[7px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[10.5px] font-mono tabular-nums text-[var(--text-secondary)]">
            {Math.round(state.settings.fps)} fps
          </span>
          <InfoTip
            title="Sequence Format"
            description="Current resolution and frame rate shared identically between WebGL2 preview and final MP4 export."
            size={12}
          />
        </div>
      </div>

      {/* Center: Rounded History Controls */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={!envelope.can_undo}
          onClick={() => dispatch({ command: "undo" })}
          className="h-8 w-8 rounded-[8px] hover:bg-[var(--bg-elevated)] disabled:opacity-25 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors flex items-center justify-center"
          title="Undo (Ctrl+Z)"
        >
          <ArrowCounterClockwise size={15} />
        </button>
        <button
          type="button"
          disabled={!envelope.can_redo}
          onClick={() => dispatch({ command: "redo" })}
          className="h-8 w-8 rounded-[8px] hover:bg-[var(--bg-elevated)] disabled:opacity-25 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors flex items-center justify-center"
          title="Redo (Ctrl+Y)"
        >
          <ArrowClockwise size={15} />
        </button>

        {envelope.can_undo_ai && (
          <div className="flex items-center gap-1 ml-1 pl-2 border-l border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => dispatch({ command: "undo_last_ai_action" })}
              className="h-7 px-2.5 rounded-[8px] bg-[var(--lavender-soft)] hover:bg-[var(--lavender)]/25 border border-[var(--lavender-border)] text-[var(--lavender)] text-[11px] font-medium transition-colors whitespace-nowrap"
            >
              Undo AI
            </button>
            <InfoTip
              title="Undo Last AI Action"
              description="Reverts the most recent edit or batch executed by an MCP agent without undoing your own edits."
              size={12}
            />
          </div>
        )}
      </div>

      {/* Right: File Actions, MCP Pill, Mint Green Rounded Export Button */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={openProject}
          className="h-8 w-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
          title="Open .cadence project (Ctrl+O)"
        >
          <FolderOpen size={15} />
        </button>
        <button
          type="button"
          onClick={saveProject}
          className="h-8 w-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
          title="Save .cadence project (Ctrl+S)"
        >
          <FloppyDisk size={15} />
        </button>
        <button
          type="button"
          onClick={() => setShowShortcutsModal(true)}
          className="h-8 w-8 rounded-[8px] hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center transition-colors"
          title="Keyboard shortcuts (?)"
        >
          <Keyboard size={15} />
        </button>

        <button
          type="button"
          onClick={() => setInspectorMode(inspectorMode === "chat" ? "inspector" : "chat")}
          className={`h-8 px-3 rounded-[9px] border text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ml-1 ${
            inspectorMode === "chat"
              ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
              : "bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border-[var(--border-strong)] text-[var(--text-primary)]"
          }`}
        >
          <ChatCircleDots size={14} />
          <span>AI Chat</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowAiModal(true)}
            className="h-8 px-2.5 rounded-[9px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
            <TerminalWindow size={14} />
            <span>MCP</span>
          </button>
          <InfoTip
            title="MCP Agent Bridge"
            description="Local Model Context Protocol server running on port 47890. Connect Claude, Cursor, or any MCP client to co-edit this live timeline."
            size={12}
          />
        </div>

        <button
          type="button"
          onClick={() => {
            setIsPlaying(false);
            setShowExportModal(true);
          }}
          className="h-8 px-3.5 rounded-[9px] bg-[var(--cta-bg)] hover:bg-[var(--cta-hover)] text-[var(--cta-ink)] text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <Export size={14} weight="bold" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
};
