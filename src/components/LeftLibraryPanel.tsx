import React, { useMemo, useState } from "react";
import {
  Aperture,
  FilmStrip,
  FolderPlus,
  MagnifyingGlass,
  Monitor,
  MusicNotes,
  Plus,
  Shuffle,
  Sliders,
  Television,
  TextT,
  Trash,
  WaveSine,
} from "@phosphor-icons/react";
import { thumbUrl } from "../api";
import { TRANSITION_PRESETS } from "../engine/transitions";
import { useStudioStore, type LeftBinTab } from "../store/useStudioStore";
import { InfoTip } from "./InfoTip";

interface EffectCatalogItem {
  id: string;
  name: string;
  tag: string;
  description: string;
  icon: React.ReactNode;
}

const EFFECT_CATALOG: EffectCatalogItem[] = [
  {
    id: "bloom",
    name: "Cinema Bloom",
    tag: "Optics",
    description: "Softens bright highlights into a filmic optical glow across the frame.",
    icon: <Aperture size={14} />,
  },
  {
    id: "halation",
    name: "Film Halation",
    tag: "Optics",
    description: "Adds warm 35mm highlight bloom and horizontal anamorphic streaks.",
    icon: <Aperture size={14} />,
  },
  {
    id: "radial_blur",
    name: "Radial Speed Blur",
    tag: "Motion",
    description: "Directional zoom blur radiating from the center for kinetic speed ramps.",
    icon: <Aperture size={14} />,
  },
  {
    id: "chromatic",
    name: "Chromatic Lens",
    tag: "Optics",
    description: "Radial RGB edge dispersion simulating wide-angle vintage glass.",
    icon: <Aperture size={14} />,
  },
  {
    id: "rgb_glitch",
    name: "RGB Glitch",
    tag: "Digital",
    description: "Animated horizontal scanline jitter with chromatic channel offsets.",
    icon: <WaveSine size={14} />,
  },
  {
    id: "vhs",
    name: "VHS Retro",
    tag: "Analog",
    description: "Analog tape tracking wobble, soft chroma bleed, scanlines, and grain.",
    icon: <Television size={14} />,
  },
  {
    id: "crt",
    name: "CRT Monitor",
    tag: "Analog",
    description: "Curved broadcast tube geometry with RGB phosphor aperture scanlines.",
    icon: <Monitor size={14} />,
  },
  {
    id: "fisheye",
    name: "Fisheye Warp",
    tag: "Lens",
    description: "Ultra-wide barrel lens distortion for action and music-video framing.",
    icon: <Aperture size={14} />,
  },
  {
    id: "prism",
    name: "Prism Split",
    tag: "Optics",
    description: "Mirrored geometric kaleidoscope refraction blended over your footage.",
    icon: <Sliders size={14} />,
  },
  {
    id: "grain",
    name: "Film Grain",
    tag: "Texture",
    description: "Frame-by-frame animated luminance grain to unify digital footage.",
    icon: <FilmStrip size={14} />,
  },
  {
    id: "neon_edge",
    name: "Edge Outline",
    tag: "Stylized",
    description: "Real-time GPU Sobel edge detection overlaid with luminous contours.",
    icon: <Sliders size={14} />,
  },
];

const TITLE_PRESETS = [
  {
    name: "Headline Pop",
    content: "CADENCE",
    animation: "pop",
    fontSize: 72,
    bgColor: null,
    description: "Spring-scale headline ideal for opening hooks and chapter markers.",
  },
  {
    name: "Karaoke Captions",
    content: "Synced live captions",
    animation: "karaoke_highlight",
    fontSize: 56,
    bgColor: "rgba(16,17,20,0.8)",
    description: "Highlights each word progressively across the clip duration.",
  },
  {
    name: "Word Bounce",
    content: "Cut faster together",
    animation: "word_bounce",
    fontSize: 60,
    bgColor: null,
    description: "Staggers every word with a timed entrance.",
  },
  {
    name: "Cinema Tracking",
    content: "CHAPTER ONE",
    animation: "cinematic_tracking",
    fontSize: 52,
    bgColor: null,
    description: "Gradually widens letter spacing with a slow theatrical fade-in.",
  },
  {
    name: "Glitch Title",
    content: "SIGNAL LOST",
    animation: "glitch_text",
    fontSize: 66,
    bgColor: null,
    description: "Splits typography into animated chromatic offset layers.",
  },
  {
    name: "Lower Third",
    content: "Speaker Name",
    animation: "slide_up",
    fontSize: 44,
    bgColor: "rgba(20,21,26,0.88)",
    description: "Smooth upward reveal inside a rounded matte pill for interviews.",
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
  const addTextPreset = useStudioStore((s) => s.addTextPreset);
  const dispatch = useStudioStore((s) => s.dispatch);
  const notify = useStudioStore((s) => s.notify);

  const [query, setQuery] = useState("");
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

  const filteredEffects = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return EFFECT_CATALOG;
    return EFFECT_CATALOG.filter(
      (e) => e.name.toLowerCase().includes(q) || e.tag.toLowerCase().includes(q),
    );
  }, [query]);

  const filteredTransitions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return TRANSITION_PRESETS;
    return TRANSITION_PRESETS.filter(
      (t) => t.label.toLowerCase().includes(q) || t.category.toLowerCase().includes(q),
    );
  }, [query]);

  const tabs: { id: LeftBinTab; label: string; icon: React.ReactNode }[] = [
    { id: "media", label: "Media", icon: <FilmStrip size={13} /> },
    { id: "effects", label: "Effects", icon: <Sliders size={13} /> },
    { id: "titles", label: "Titles", icon: <TextT size={13} /> },
    { id: "transitions", label: "Trans", icon: <Shuffle size={13} /> },
  ];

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
    <aside className="w-[272px] shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] flex flex-col min-h-0 select-none">
      {/* 4-Tab Strip with Soft Lavender Active Underline */}
      <div className="border-b border-[var(--border-subtle)] shrink-0">
        <div className="grid grid-cols-4 h-10 px-1">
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
                className={`text-[11px] font-medium flex items-center justify-center gap-1 border-b-2 transition-colors ${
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

        {leftBinTab === "effects" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                GPU Shader FX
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
                className="flex items-center justify-between gap-2 p-2.5 rounded-[10px] bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--lavender-border)] transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-[8px] bg-[var(--lavender-soft)] text-[var(--lavender)] flex items-center justify-center shrink-0">
                    {ef.icon}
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

            <div className="grid grid-cols-2 gap-2">
              {filteredTransitions.map((tr) => {
                const isSelected = selectedClip?.transition_out?.transition_id === tr.id;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    onClick={() => applyTransitionToSelected(tr.id, tr.label)}
                    className={`p-2.5 rounded-[10px] text-left border transition-colors ${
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
