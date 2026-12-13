import React, { useState } from "react";
import { Check, Copy, TerminalWindow, X } from "@phosphor-icons/react";
import { useStudioStore } from "../store/useStudioStore";
import { InfoTip } from "./InfoTip";

export const AiConnectModal: React.FC = () => {
  const aiInfo = useStudioStore((s) => s.aiInfo);
  const setShowAiModal = useStudioStore((s) => s.setShowAiModal);
  const [copied, setCopied] = useState(false);

  const configPayload = aiInfo?.claude_mcp_config ?? {
    mcpServers: {
      cadence: {
        command: "acut-mcp",
        env: { ACUT_SERVER_URL: "http://127.0.0.1:47890/mcp" },
      },
    },
  };

  const copyConfig = () => {
    navigator.clipboard.writeText(JSON.stringify(configPayload, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#07080B]/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[14px] shadow-[0_24px_64px_rgba(0,0,0,0.7)] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <TerminalWindow size={16} className="text-[var(--accent)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              Connect an AI Co-Editor (MCP)
            </h2>
            <InfoTip
              title="21 Live MCP Tools"
              description="Agents can inspect WebGL2 frames, detect silences/scenes/beats, cut, trim, color grade, apply LUTs, add transitions, and batch-edit atomically."
            />
          </div>
          <button
            type="button"
            onClick={() => setShowAiModal(false)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-[6px] hover:bg-[var(--bg-elevated)] transition-colors"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <p className="text-[var(--text-secondary)] leading-relaxed">
            Every action in Cadence shares one live command bus. Paste this config into Claude
            Desktop, Cursor, Windsurf, or any MCP client to co-edit this exact timeline together.
          </p>

          <div className="grid grid-cols-2 gap-2.5 font-mono text-[11px]">
            <div className="p-2.5 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)]">
              <div className="text-[var(--text-muted)] text-[10px] mb-1">MCP HTTP Endpoint</div>
              <div className="text-[var(--accent)] truncate">
                {aiInfo?.mcp_http_endpoint || "http://127.0.0.1:47890/mcp"}
              </div>
            </div>
            <div className="p-2.5 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)]">
              <div className="text-[var(--text-muted)] text-[10px] mb-1">Live State WebSocket</div>
              <div className="text-[var(--text-primary)] truncate">
                {aiInfo?.ws_endpoint || "ws://127.0.0.1:47890/ws"}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">MCP Client Config (JSON)</span>
              <button
                type="button"
                onClick={copyConfig}
                className="h-7 px-2.5 rounded-[6px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] flex items-center gap-1.5 transition-colors"
              >
                {copied ? <Check size={13} className="text-[#46B881]" /> : <Copy size={13} />}
                <span>{copied ? "Copied" : "Copy JSON"}</span>
              </button>
            </div>
            <pre className="p-3 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-secondary)] overflow-x-auto leading-relaxed">
              {JSON.stringify(configPayload, null, 2)}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
