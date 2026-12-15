import React, { useEffect, useMemo, useState } from "react";
import {
  Aperture,
  FilmStrip,
  FolderPlus,
  MagnifyingGlass,
  MusicNotes,
  Palette,
  Plus,
  Shuffle,
  Sliders,
  SpeakerHigh,
  Stack,
  TextT,
  Trash,
} from "@phosphor-icons/react";
import { fetchBuiltinSfx, thumbUrl } from "../api";
import { EFFECT_CATALOG } from "../engine/effectsCatalog";
import { BUILTIN_LUTS } from "../engine/lutParser";
import { TRANSITION_PRESETS } from "../engine/transitions";
import { useStudioStore, type LeftBinTab } from "../store/useStudioStore";
import type { BuiltinSfxInfo } from "../types";
import { InfoTip } from "./InfoTip";

const TITLE_PRESETS: {
  name: string;
  content: string;
  subtitle?: string | null;
  templateId?: string | null;
  accentColor?: string | null;
  letterSpacing?: number | null;
  animation: string;
  fontSize: number;
  bgColor: string | null;
  description: string;
}[] = [
  {
    name: "Cinema Lower Third",
    content: "MIDNIGHT RUN",
    subtitle: "SHOT ON 35MM // TOKYO",
    templateId: "cinema_lower_third",
    accentColor: "#F5C77A",
    animation: "none",
    fontSize: 44,
    bgColor: null,
    description: "Animated vertical accent bar with bold headline and tracked uppercase subtitle.",
  },
  {
    name: "Editorial Split Rule",
    content: "SOLITUDE",
    subtitle: "DIRECTED BY CADENCE STUDIO",
    templateId: "editorial_split",
    accentColor: "#A7E8B5",
    animation: "none",
    fontSize: 54,
    bgColor: null,
    description: "Wide-tracked headline over an expanding hairline divider and subtle subtitle.",
  },
  {
    name: "Minimal Chapter Card",
    content: "THE ASCENT",
    subtitle: "CHAPTER 01",
    templateId: "minimal_chapter",
    accentColor: "#A89EE8",
    animation: "none",
    fontSize: 58,
    bgColor: null,
    description: "Fine tracked eyebrow label above a clean light-weight cinematic title.",
  },
  {
    name: "Glass Studio Badge",
    content: "CADENCE LAB",
    subtitle: "EDITION 2026",
    templateId: "glass_badge",
    accentColor: "#F5C77A",
    animation: "none",
    fontSize: 42,
    bgColor: "rgba(12,15,22,0.78)",
    description: "Dark translucent rounded pill bordered in hairline accent stroke.",
  },
  {
    name: "Corner Frame Brackets",
    content: "APEX SERIES",
    subtitle: "FULL FRAME 4K",
    templateId: "accent_bracket",
    accentColor: "#00E5FF",
    animation: "none",
    fontSize: 46,
    bgColor: null,
    description: "Architectural corner viewfinder brackets framing crisp dual-line typography.",
  },
  {
    name: "Editorial Serif",
    content: "QUIET MORNING",
    animation: "editorial_fade",
    fontSize: 48,
    bgColor: null,
    description: "Refined light-weight wide-tracked title with soft shadow for film openings.",
  },
  {
    name: "Karaoke Captions",
    content: "Synced live captions",
    animation: "karaoke_highlight",
    fontSize: 54,
    bgColor: "rgba(16,17,20,0.8)",
    description: "Highlights each word progressively across the clip duration.",
  },
  {
    name: "Word Bounce",
    content: "Cut faster together",
    animation: "word_bounce",
    fontSize: 58,
    bgColor: null,
    description: "Staggers every word with a spring entrance for reels and shorts.",
  },
];

function fmtDur(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const f = Math.floor((sec - Math.floor(sec)) * 30);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
}

export const LeftLibraryPanel: React.FC = () => {
  const envelope = useStudioStore((s) => s.envelope);
  const leftBinTab = useStudioStore((s) => s.leftBinTab);
  const setLeftBinTab = useStudioStore((s) => s.setLeftBinTab);
  const importMedia = useStudioStore((s) => s.importMedia);
  const removeAsset = useStudioStore((s) => s.removeAsset);
  const addAssetAtPlayhead = useStudioStore((s) => s.addAssetAtPlayhead);
  const addEffectPreset = useStudioStore((s) => s.addEffectPreset);
  const addAdjustmentLayer = useStudioStore((s) => s.addAdjustmentLayer);
  const addSfxPreset = useStudioStore((s) => s.addSfxPreset);
  const addTextPreset = useStudioStore((s) => s.addTextPreset);
  const dispatch = useStudioStore((s) => s.dispatch);
  const notify = useStudioStore((s) => s.notify);

  const [query, setQuery] = useState("");
  const [filterCat, setFilterCat] = useState<string>("All");
  const [sfxList, setSfxList] = useState<BuiltinSfxInfo[]>([]);

  useEffect(() => {
    fetchBuiltinSfx().then((list) => {
      if (list.length > 0) setSfxList(list);
    });
  }, []);
  const assets = envelope?.state.assets ?? [];
  const selectedClipId = envelope?.state.selected_clip_id;
  const selectedClip = selectedClipId
    ? envelope?.state.clips.find((c) => c.id === selectedClipId) ?? null
    : null;

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter((a) => a.name.toLowerCase().includes(q));
  }, [assets, query]);

  const filteredLuts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return BUILTIN_LUTS.filter((l) => {
      const catOk = filterCat === "All" || l.category === filterCat;
      const qOk = !q || l.label.toLowerCase().includes(q) || l.category.toLowerCase().includes(q);
      return catOk && qOk;
    });
  }, [query, filterCat]);

  const filteredEffects = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return EFFECT_CATALOG;
    return EFFECT_CATALOG.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.tag.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q),
    );
  }, [query]);

  const filteredTransitions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return TRANSITION_PRESETS;
    return TRANSITION_PRESETS.filter(
      (t) => t.label.toLowerCase().includes(q) || t.category.toLowerCase().includes(q),
    );
  }, [query]);

  const filteredSfx = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sfxList;
    return sfxList.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [sfxList, query]);

  const tabs: { id: LeftBinTab; label: string; icon: React.ReactNode }[] = [
    { id: "media", label: "Media", icon: <FilmStrip size={12} /> },
    { id: "filters", label: "LUTs", icon: <Palette size={12} /> },
    { id: "effects", label: "FX", icon: <Sliders size={12} /> },
    { id: "sfx", label: "SFX", icon: <SpeakerHigh size={12} /> },
    { id: "titles", label: "Text", icon: <TextT size={12} /> },
    { id: "transitions", label: "Trans", icon: <Shuffle size={12} /> },
  ];

  const applyFilterToSelected = (lutId: string | null, label: string) => {
    if (!selectedClip || (selectedClip.kind.type !== "media" && selectedClip.kind.type !== "adjustment")) {
      notify("Select a video, image, or adjustment clip on the timeline first to apply a filter.");
      return;
    }
    dispatch({
      command: "set_clip_color",
      clip_id: selectedClip.id,
      color: {
        ...selectedClip.color,
        lut_path: lutId,
        lut_intensity: lutId ? Math.max(0.75, selectedClip.color.lut_intensity || 0.85) : 0,
      },
    });
    notify(lutId ? `Applied ${label} look to ${selectedClip.name}` : `Cleared filter on ${selectedClip.name}`, "success");
  };

  const applyTransitionToSelected = (transitionId: string, label: string) => {
    if (!selectedClip || selectedClip.kind.type !== "media") {
      notify("Select a video or image clip on the timeline first to apply a transition.");
      return;
    }
    dispatch({
      command: "set_clip_transition",
      clip_id: selectedClip.id,
      transition: {
        transition_id: transitionId,
        duration_sec: selectedClip.transition_out?.duration_sec ?? 0.8,
        params: {},
      },
    });
    notify(`Applied ${label} transition to ${selectedClip.name}`, "success");
  };

  return (
    <aside className="w-[248px] xl:w-[276px] shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] flex flex-col min-h-0 select-none">
      {/* 6-Tab Strip with Soft Lavender Active Underline */}
      <div className="border-b border-[var(--border-subtle)] shrink-0">
        <div className="grid grid-cols-6 h-11 px-1">
          {tabs.map((t) => {
            const active = leftBinTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setLeftBinTab(t.id);
                  setQuery("");
                }}
                className={`text-[10px] font-medium flex flex-col items-center justify-center gap-0.5 border-b-2 transition-colors ${
                  active
                    ? "border-[var(--lavender)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                <span className={active ? "text-[var(--lavender)]" : ""}>{t.icon}</span>
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Rounded Search Bar */}
        <div className="p-2.5 border-t border-[var(--border-subtle)]">
          <div className="relative">
            <MagnifyingGlass
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${leftBinTab}...`}
              className="w-full h-8 pl-8 pr-3 rounded-[9px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-border)] focus:outline-none transition-colors"
            />
          </div>
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {leftBinTab === "media" && (
          <>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={importMedia}
                className="flex-1 h-8 px-3 rounded-[9px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] flex items-center justify-center gap-2 transition-colors"
              >
                <FolderPlus size={14} className="text-[var(--accent)]" />
                <span>Import Media</span>
              </button>
              <InfoTip
                title="Import Media"
                description="Load local MP4, MOV, MKV, WebM videos, PNG/JPG/WebP images, or MP3/WAV audio. Videos automatically build all-keyframe scrub proxies and real waveforms."
              />
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Project Media
                </span>
                <InfoTip
                  title="Project Media Grid"
                  description="Click + Main to append at the playhead, or + Overlay for picture-in-picture compositing."
                  size={12}
                />
              </div>
              <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                ({assets.length} {assets.length === 1 ? "item" : "items"})
              </span>
            </div>

            {filteredAssets.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-base)]/60 px-4 py-8 text-center space-y-1.5">
                <FilmStrip size={22} className="mx-auto text-[var(--text-muted)]" />
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  {assets.length === 0 ? "No media yet" : "No matching items"}
                </p>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  Import footage or ask a connected MCP agent to add media.
                </p>
              </div>
            ) : (
              /* 2-Column Rounded Visual Media Grid */
              <div className="grid grid-cols-2 gap-2.5">
                {filteredAssets.map((asset) => (
                  <div
                    key={asset.id}
                    className="group rounded-[10px] bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] overflow-hidden transition-colors flex flex-col"
                  >
                    {/* 16:9 Lightweight JPEG Thumbnail Area (zero extra video decoders) */}
                    <div className="relative aspect-video bg-[#1E2129] flex items-center justify-center overflow-hidden">
                      {asset.kind === "image" || asset.thumbnail_path ? (
                        <img
                          key={asset.thumbnail_path || asset.id}
                          src={thumbUrl(asset.id, asset.thumbnail_path || asset.path)}
                          alt={asset.name}
                          loading="lazy"
                          onLoad={(e) => {
                            e.currentTarget.style.display = "";
                          }}
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                          className="w-full h-full object-cover"
                        />
                      ) : asset.kind === "video" ? (
                        <FilmStrip size={20} className="text-[var(--text-muted)]" />
                      ) : (
                        <MusicNotes size={20} className="text-[var(--accent)]/80" />
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeAsset(asset.id);
                        }}
                        title={`Remove ${asset.name} from project`}
                        className="absolute top-1 right-1 w-6 h-6 rounded-[6px] bg-black/75 hover:bg-[var(--danger)] text-white/85 hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center transition-all"
                      >
                        <Trash size={12} />
                      </button>

                      <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-[5px] bg-black/75 font-mono text-[9px] text-[var(--text-primary)] tabular-nums">
                        {fmtDur(asset.duration_sec)}
                      </span>
                      {asset.kind === "video" && (
                        <span
                          className={`absolute top-1 left-1 w-2 h-2 rounded-full ${
                            asset.proxy_ready ? "bg-[var(--accent)]" : "bg-[var(--lavender)] animate-pulse"
                          }`}
                          title={asset.proxy_ready ? "Ready for fast scrubbing" : "Preparing media"}
                        />
                      )}
                    </div>

                    <div className="p-2 space-y-1.5">
                      <div className="text-[10.5px] font-medium text-[var(--text-primary)] truncate">
                        {asset.name}
                      </div>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => addAssetAtPlayhead(asset)}
                          className="flex-1 h-6 rounded-[6px] bg-[var(--bg-elevated)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] text-[10px] font-medium text-[var(--text-secondary)] flex items-center justify-center gap-0.5 transition-colors"
                        >
                          <Plus size={9} /> Main
                        </button>
                        {asset.kind !== "audio" && (
                          <button
                            type="button"
                            onClick={() => addAssetAtPlayhead(asset, "track_overlay_1")}
                            className="flex-1 h-6 rounded-[6px] bg-[var(--bg-elevated)] hover:bg-[var(--lavender-soft)] hover:text-[var(--lavender)] text-[10px] text-[var(--text-muted)] flex items-center justify-center gap-0.5 transition-colors"
                          >
                            <Plus size={9} /> PiP
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {leftBinTab === "filters" && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  3D LUT Cinema Filters
                </span>
                <InfoTip
                  title="20 Real 3D LUT Looks"
                  description="Select a video or image clip, then click any 17x17x17 WebGL2 3D LUT look to transform its color palette instantly."
                  size={12}
                />
              </div>
              {selectedClip?.color?.lut_path && (
                <button
                  type="button"
                  onClick={() => applyFilterToSelected(null, "None")}
                  className="text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1">
              {["All", "Cinema", "Film Stock", "Moody", "Editorial", "Monochrome"].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setFilterCat(cat)}
                  className={`px-2 py-0.5 rounded-[6px] text-[10px] border transition-colors ${
                    filterCat === cat
                      ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                      : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {filteredLuts.map((lut) => {
                const isSelected = selectedClip?.color?.lut_path === lut.id;
                return (
                  <button
                    key={lut.id}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        "application/x-cadence-filter",
                        JSON.stringify({ id: lut.id, label: lut.label }),
                      );
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    onClick={() => applyFilterToSelected(lut.id, lut.label)}
                    className={`p-2 rounded-[9px] text-left border cursor-grab active:cursor-grabbing transition-colors ${
                      isSelected
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                        : "bg-[var(--bg-base)] border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)]"
                    }`}
                  >
                    <div
                      className="h-1.5 w-full rounded-full mb-1.5 opacity-90"
                      style={{ background: lut.swatch }}
                    />
                    <div className="text-[11px] font-medium truncate">{lut.label}</div>
                    <div className="text-[9.5px] text-[var(--text-muted)] mt-0.5 truncate">
                      {lut.category}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {leftBinTab === "effects" && (
          <div className="space-y-2">
            {/* Master Adjustment Layer Card */}
            <div className="p-2.5 rounded-[10px] bg-[var(--accent-soft)]/50 border border-[var(--accent-border)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-[8px] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                  <Stack size={14} />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                      Adjustment Layer
                    </span>
                    <InfoTip
                      title="Global Adjustment Layer"
                      description="Grades, LUTs, Color Wheels, Luma Curve, and Lightroom Masks placed on an Adjustment Layer apply uniformly across all video clips below."
                      size={11}
                    />
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">Global Grade Span</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => addAdjustmentLayer()}
                className="h-7 px-2.5 rounded-[7px] bg-[var(--accent)] text-[#111E16] hover:brightness-110 text-[11px] font-semibold transition-all shrink-0"
              >
                + Add
              </button>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                GPU Shader FX ({filteredEffects.length})
              </span>
              <InfoTip
                title="GPU Shader Effects"
                description="Drops a 3-second adjustable shader span onto Effects 1 at the playhead. Drag its rounded handles on the timeline to span any duration."
                size={12}
              />
            </div>

            {filteredEffects.map((ef) => (
              <div
                key={ef.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    "application/x-cadence-effect",
                    JSON.stringify({ id: ef.id, name: ef.name }),
                  );
                  e.dataTransfer.effectAllowed = "copy";
                }}
                className="flex items-center justify-between gap-2 p-2.5 rounded-[10px] bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--lavender-border)] cursor-grab active:cursor-grabbing transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-[8px] bg-[var(--lavender-soft)] text-[var(--lavender)] flex items-center justify-center shrink-0">
                    <Aperture size={14} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1">
                      <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                        {ef.name}
                      </span>
                      <InfoTip title={ef.name} description={ef.description} size={11} />
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">{ef.tag}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => addEffectPreset(ef.id, ef.name)}
                  className="h-7 px-2.5 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] transition-colors shrink-0"
                >
                  Add
                </button>
              </div>
            ))}
          </div>
        )}

        {leftBinTab === "sfx" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                Studio Sound FX ({filteredSfx.length})
              </span>
              <InfoTip
                title="Built-In Synthesized Sound Design"
                description="44.1kHz stereo whooshes, trailer risers, sub drops, and camera shutters. Click Add to place at the playhead or drag directly onto any timeline spot."
                size={12}
              />
            </div>

            {filteredSfx.map((sfx) => (
              <div
                key={sfx.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    "application/x-cadence-sfx",
                    JSON.stringify({ id: sfx.id, name: sfx.name }),
                  );
                  e.dataTransfer.effectAllowed = "copy";
                }}
                className="flex items-center justify-between gap-2 p-2.5 rounded-[10px] bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] cursor-grab active:cursor-grabbing transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-[8px] bg-[#6E9B80]/20 text-[#A7E8B5] flex items-center justify-center shrink-0">
                    <SpeakerHigh size={14} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1">
                      <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                        {sfx.name}
                      </span>
                      <InfoTip title={sfx.name} description={sfx.description} size={11} />
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] font-mono">
                      {sfx.category} · {sfx.duration_sec.toFixed(2)}s
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => addSfxPreset(sfx.id, sfx.name)}
                  className="h-7 px-2.5 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] transition-colors shrink-0"
                >
                  Add
                </button>
              </div>
            ))}
          </div>
        )}

        {leftBinTab === "titles" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                Kinetic Titles
              </span>
              <InfoTip
                title="Kinetic Typography"
                description="Adds an animated title clip onto Text 1 at the playhead. Select it to customize wording, font, stroke, and kinetic animation."
                size={12}
              />
            </div>

            {TITLE_PRESETS.map((preset) => (
              <div
                key={preset.name}
                className="p-2.5 rounded-[10px] bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] transition-colors flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                      {preset.name}
                    </span>
                    <InfoTip title={preset.name} description={preset.description} size={11} />
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)] truncate mt-0.5">
                    {preset.content}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    addTextPreset({
                      content: preset.content,
                      subtitle: preset.subtitle ?? null,
                      templateId: preset.templateId ?? null,
                      accentColor: preset.accentColor ?? null,
                      letterSpacing: preset.letterSpacing ?? null,
                      animation: preset.animation,
                      fontSize: preset.fontSize,
                      bgColor: preset.bgColor,
                    })
                  }
                  className="h-7 px-2.5 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] transition-colors shrink-0"
                >
                  Add
                </button>
              </div>
            ))}
          </div>
        )}

        {leftBinTab === "transitions" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                GLSL Transitions
              </span>
              <InfoTip
                title="GPU Transitions"
                description="Select a video or image clip on the timeline, then click any transition to blend smoothly into the following clip."
                size={12}
              />
            </div>

            <p className="text-[10.5px] text-[var(--text-muted)]">
              Drag any transition onto the cut between two clips, or click to apply.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {filteredTransitions.map((tr) => {
                const isSelected = selectedClip?.transition_out?.transition_id === tr.id;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        "application/x-cadence-transition",
                        JSON.stringify({ id: tr.id, label: tr.label }),
                      );
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    onClick={() => applyTransitionToSelected(tr.id, tr.label)}
                    className={`p-2.5 rounded-[10px] text-left border cursor-grab active:cursor-grabbing transition-colors ${
                      isSelected
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                        : "bg-[var(--bg-base)] border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="text-[11px] font-medium truncate">{tr.label}</div>
                    <div className="text-[9.5px] text-[var(--text-muted)] mt-0.5">{tr.category}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
