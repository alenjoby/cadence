import React, { useEffect, useRef, useState } from "react";
import {
  ArrowCounterClockwise,
  CheckCircle,
  GearSix,
  PaperPlaneTilt,
  Trash,
  WarningCircle,
  Wrench,
} from "@phosphor-icons/react";
import { useStudioStore, type AiProviderId } from "../store/useStudioStore";
import { InfoTip } from "./InfoTip";

const PROVIDER_DEFAULTS: Record<AiProviderId, { label: string; model: string; baseUrl: string; needsKey: boolean }> = {
  gemini: {
    label: "Google Gemini",
    model: "gemini-2.5-flash",
    baseUrl: "",
    needsKey: true,
  },
  openai: {
    label: "OpenAI",
    model: "gpt-4o",
    baseUrl: "",
    needsKey: true,
  },
  anthropic: {
    label: "Anthropic Claude",
    model: "claude-sonnet-4-20250514",
    baseUrl: "",
    needsKey: true,
  },
  openrouter: {
    label: "OpenRouter",
    model: "google/gemini-2.5-flash",
    baseUrl: "https://openrouter.ai/api/v1",
    needsKey: true,
  },
  ollama: {
    label: "Ollama (Local)",
    model: "llama3.2",
    baseUrl: "http://127.0.0.1:11434/v1",
    needsKey: false,
  },
  custom: {
    label: "Custom OpenAI API",
    model: "gpt-4o-mini",
    baseUrl: "http://127.0.0.1:8000/v1",
    needsKey: false,
  },
};

const QUICK_PROMPTS = [
  "Remove silences from the first video clip",
  "Split the main video on scene cuts",
  "Apply a cinematic color grade and film grain",
  "Add a bold pop-in title at the start",
];

export const AiChatPanel: React.FC = () => {
  const envelope = useStudioStore((s) => s.envelope);
  const aiChatConfig = useStudioStore((s) => s.aiChatConfig);
  const setAiChatConfig = useStudioStore((s) => s.setAiChatConfig);
  const chatMessages = useStudioStore((s) => s.chatMessages);
  const chatSending = useStudioStore((s) => s.chatSending);
  const liveAiStatus = useStudioStore((s) => s.liveAiStatus);
  const sendChatPrompt = useStudioStore((s) => s.sendChatPrompt);
  const clearChat = useStudioStore((s) => s.clearChat);
  const dispatch = useStudioStore((s) => s.dispatch);

  const needsSetup =
    PROVIDER_DEFAULTS[aiChatConfig.provider].needsKey && !aiChatConfig.apiKey.trim();
  const [showSettings, setShowSettings] = useState(needsSetup);
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages, chatSending, liveAiStatus]);

  const handleProviderChange = (next: AiProviderId) => {
    const def = PROVIDER_DEFAULTS[next];
    setAiChatConfig({
      provider: next,
      model: def.model,
      baseUrl: def.baseUrl,
    });
  };

  const handleSend = () => {
    if (!draft.trim() || chatSending) return;
    if (needsSetup) {
      setShowSettings(true);
      return;
    }
    const text = draft;
    setDraft("");
    sendChatPrompt(text);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Header Bar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              needsSetup ? "bg-amber-400" : "bg-[var(--accent)]"
            }`}
          />
          <span className="text-[11px] font-medium text-[var(--text-primary)] truncate">
            {PROVIDER_DEFAULTS[aiChatConfig.provider].label} · {aiChatConfig.model}
          </span>
          <InfoTip
            title="Built-in AI Video Co-Editor"
            description="Connect your Gemini, OpenAI, Claude, OpenRouter, or local Ollama model. The AI directly executes timeline cuts, transitions, grading, and frame inspection in real time."
            size={12}
          />
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {chatMessages.length > 0 && (
            <button
              type="button"
              onClick={clearChat}
              className="p-1.5 rounded-[7px] hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
              title="Clear chat history"
            >
              <Trash size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSettings((s) => !s)}
            className={`h-7 px-2 rounded-[7px] border text-[11px] font-medium flex items-center gap-1 transition-colors ${
              showSettings
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <GearSix size={13} />
            <span>API</span>
          </button>
        </div>
      </div>

      {/* Collapsible API Configuration Drawer */}
      {showSettings && (
        <div className="p-3 bg-[var(--bg-base)] border-b border-[var(--border-subtle)] space-y-2.5 shrink-0">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[10.5px] text-[var(--text-muted)] block">Provider</label>
              <select
                value={aiChatConfig.provider}
                onChange={(e) => handleProviderChange(e.target.value as AiProviderId)}
                className="w-full h-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-[7px] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
              >
                {(Object.keys(PROVIDER_DEFAULTS) as AiProviderId[]).map((key) => (
                  <option key={key} value={key}>
                    {PROVIDER_DEFAULTS[key].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[10.5px] text-[var(--text-muted)] block">Model</label>
              <input
                type="text"
                value={aiChatConfig.model}
                onChange={(e) => setAiChatConfig({ model: e.target.value })}
                placeholder="Model name"
                className="w-full h-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs font-mono text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[10.5px] text-[var(--text-muted)] block">
              API Key {aiChatConfig.provider === "ollama" ? "(optional for local Ollama)" : "(stored locally)"}
            </label>
            <input
              type="password"
              value={aiChatConfig.apiKey}
              onChange={(e) => setAiChatConfig({ apiKey: e.target.value })}
              placeholder={
                aiChatConfig.provider === "gemini"
                  ? "AIza..."
                  : aiChatConfig.provider === "anthropic"
                    ? "sk-ant-..."
                    : "sk-..."
              }
              className="w-full h-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs font-mono text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
            />
          </div>

          {(aiChatConfig.provider === "ollama" ||
            aiChatConfig.provider === "openrouter" ||
            aiChatConfig.provider === "custom") && (
            <div className="space-y-1">
              <label className="text-[10.5px] text-[var(--text-muted)] block">Base URL</label>
              <input
                type="text"
                value={aiChatConfig.baseUrl}
                onChange={(e) => setAiChatConfig({ baseUrl: e.target.value })}
                placeholder="http://127.0.0.1:11434/v1"
                className="w-full h-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs font-mono text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
              />
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="h-7 px-3 rounded-[7px] bg-[var(--cta-bg)] hover:bg-[var(--cta-hover)] text-[var(--cta-ink)] text-[11px] font-semibold transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {chatMessages.length === 0 ? (
          <div className="space-y-3 py-4">
            <div className="text-center px-3 space-y-1">
              <p className="text-xs font-medium text-[var(--text-primary)]">
                Edit with AI directly inside Cadence
              </p>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                Ask for cuts, silence removal, color grading, transitions, text, or visual frame checks.
              </p>
            </div>

            <div className="space-y-1.5 pt-1">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={chatSending}
                  onClick={() => {
                    if (needsSetup) {
                      setShowSettings(true);
                    } else {
                      sendChatPrompt(q);
                    }
                  }}
                  className="w-full text-left px-3 py-2 rounded-[9px] bg-[var(--bg-base)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          chatMessages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col gap-1.5 ${msg.role === "user" ? "items-end" : "items-start"}`}
            >
              {msg.toolEvents && msg.toolEvents.length > 0 && (
                <div className="w-full space-y-1">
                  {msg.toolEvents.map((ev, idx) => (
                    <div
                      key={`${msg.id}_t_${idx}`}
                      className="px-2.5 py-1.5 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)] flex items-center gap-2 text-[10.5px]"
                    >
                      {ev.ok ? (
                        <CheckCircle size={13} className="text-[var(--accent)] shrink-0" />
                      ) : (
                        <WarningCircle size={13} className="text-[var(--danger)] shrink-0" />
                      )}
                      <Wrench size={11} className="text-[var(--lavender)] shrink-0" />
                      <span className="font-mono text-[var(--text-primary)] shrink-0">
                        {ev.tool}
                      </span>
                      <span className="text-[var(--text-muted)] truncate">{ev.summary}</span>
                    </div>
                  ))}
                </div>
              )}

              <div
                className={`max-w-[92%] px-3 py-2 rounded-[10px] text-xs leading-relaxed whitespace-pre-wrap ${
                  msg.role === "user"
                    ? "bg-[var(--lavender-soft)] border border-[var(--lavender-border)] text-[var(--text-primary)]"
                    : msg.error
                      ? "bg-[var(--danger)]/10 border border-[var(--danger)]/35 text-red-200"
                      : "bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                }`}
              >
                {msg.content}
              </div>

              {msg.role === "assistant" && msg.usage && msg.usage.total_tokens > 0 && (
                <div className="px-1 text-[9.5px] font-mono text-[var(--text-muted)] tabular-nums">
                  {msg.usage.total_tokens >= 1000
                    ? `${(msg.usage.total_tokens / 1000).toFixed(1)}k`
                    : msg.usage.total_tokens}{" "}
                  tok
                  {msg.usage.cached_tokens > 0 && (
                    <span className="text-[var(--accent)]">
                      {" "}
                      ({msg.usage.cached_tokens >= 1000
                        ? `${(msg.usage.cached_tokens / 1000).toFixed(1)}k`
                        : msg.usage.cached_tokens}{" "}
                      cached)
                    </span>
                  )}
                </div>
              )}
            </div>
          ))
        )}

        {chatSending && (
          <div className="w-full space-y-1.5">
            {liveAiStatus?.steps.map((ev, idx) => (
              <div
                key={`live_step_${idx}`}
                className="px-2.5 py-1.5 rounded-[8px] bg-[var(--bg-base)] border border-[var(--border-subtle)] flex items-center gap-2 text-[10.5px]"
              >
                {ev.summary === "Running..." ? (
                  <span className="w-3 h-3 rounded-full border-2 border-[var(--lavender)] border-t-transparent animate-spin shrink-0" />
                ) : ev.ok ? (
                  <CheckCircle size={13} className="text-[var(--accent)] shrink-0" />
                ) : (
                  <WarningCircle size={13} className="text-[var(--danger)] shrink-0" />
                )}
                <Wrench size={11} className="text-[var(--lavender)] shrink-0" />
                <span className="font-mono text-[var(--text-primary)] shrink-0">
                  {ev.tool}
                </span>
                <span className="text-[var(--text-muted)] truncate">{ev.summary}</span>
              </div>
            ))}
            <div className="px-3 py-2 rounded-[10px] bg-[var(--bg-base)] border border-[var(--accent-border)] text-[11.5px] text-[var(--accent)] flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
              <span className="truncate">{liveAiStatus?.message || "Thinking..."}</span>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Input Composer + Quick Undo AI */}
      <div className="p-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2 shrink-0">
        {envelope?.can_undo_ai && (
          <button
            type="button"
            onClick={() => dispatch({ command: "undo_last_ai_action" })}
            className="w-full h-7 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center gap-1.5 transition-colors"
          >
            <ArrowCounterClockwise size={12} />
            <span>Undo last AI edit</span>
          </button>
        )}

        <div className="flex items-end gap-1.5">
          <textarea
            rows={2}
            value={draft}
            disabled={chatSending}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={needsSetup ? "Configure API key above first..." : "Tell Cadence AI what to edit..."}
            className="flex-1 resize-none bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[9px] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-border)] focus:outline-none"
          />
          <button
            type="button"
            disabled={chatSending || !draft.trim()}
            onClick={handleSend}
            className="h-9 w-9 rounded-[9px] bg-[var(--cta-bg)] hover:bg-[var(--cta-hover)] disabled:opacity-35 text-[var(--cta-ink)] flex items-center justify-center shrink-0 transition-colors"
            title="Send (Enter)"
          >
            <PaperPlaneTilt size={15} weight="fill" />
          </button>
        </div>
      </div>
    </div>
  );
};
