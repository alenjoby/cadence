import React, { useEffect, useRef } from "react";
import {
  Aperture,
  ArrowCounterClockwise,
  ChatCircleDots,
  Diamond,
  Faders,
  FilmStrip,
  FolderOpen,
  Palette,
  Scissors,
  Selection,
  Shuffle,
  SlidersHorizontal,
  SpeakerHigh,
  TerminalWindow,
  Trash,
  User,
  Waveform,
} from "@phosphor-icons/react";
import { pickLutFilePath, thumbUrl } from "../api";
import { BUILTIN_LUTS } from "../engine/lutParser";
import { TRANSITION_PRESETS } from "../engine/transitions";
import { useStudioStore, type MediaInspectorTab } from "../store/useStudioStore";
import type { ChromaKey, Clip, ColorGrade, Keyframe, MaskConfig, Transform } from "../types";
import { AiChatPanel } from "./AiChatPanel";
import { InfoTip } from "./InfoTip";
import { StudioSlider } from "./StudioSlider";

interface InspectorPanelProps {
  onJumpToTime: (sec: number) => void;
}

const EFFECT_PRESETS = [
  { id: "rgb_glitch", label: "RGB Glitch" },
  { id: "vhs", label: "VHS Retro" },
  { id: "bloom", label: "Cinema Bloom" },
  { id: "halation", label: "Film Halation" },
  { id: "radial_blur", label: "Radial Blur" },
  { id: "chromatic", label: "Chromatic Lens" },
  { id: "fisheye", label: "Fisheye Warp" },
  { id: "prism", label: "Prism Split" },
  { id: "crt", label: "CRT Monitor" },
  { id: "blur", label: "Gaussian Blur" },
  { id: "vignette", label: "Vignette" },
  { id: "grain", label: "Film Grain" },
  { id: "neon_edge", label: "Neon Edge" },
];

const BLEND_MODES = ["normal", "screen", "multiply", "overlay", "lighten", "darken"];
const MASK_SHAPES = ["none", "circle", "rectangle", "split", "filmstrip", "heart"];
const FONT_FAMILIES = ["IBM Plex Sans", "Inter", "Georgia", "IBM Plex Mono", "Impact"];
const TEXT_ANIMATIONS = [
  { id: "none", label: "None" },
  { id: "fade", label: "Fade In" },
  { id: "pop", label: "Pop" },
  { id: "slide_up", label: "Slide Up" },
  { id: "typewriter", label: "Typewriter" },
  { id: "word_bounce", label: "Word Bounce" },
  { id: "karaoke_highlight", label: "Karaoke Sweep" },
  { id: "wave", label: "Wave" },
  { id: "glitch_text", label: "Glitch Text" },
  { id: "cinematic_tracking", label: "Cinema Track" },
];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({ onJumpToTime }) => {
  const envelope = useStudioStore((s) => s.envelope);
  const playheadSec = useStudioStore((s) => s.localPlayhead);
  const inspectorMode = useStudioStore((s) => s.inspectorMode);
  const setInspectorMode = useStudioStore((s) => s.setInspectorMode);
  const mediaTab = useStudioStore((s) => s.mediaInspectorTab);
  const setMediaTab = useStudioStore((s) => s.setMediaInspectorTab);
  const chatSending = useStudioStore((s) => s.chatSending);
  const beatMarkers = useStudioStore((s) => s.beatMarkers);
  const setBeatMarkers = useStudioStore((s) => s.setBeatMarkers);
  const lastBpm = useStudioStore((s) => s.lastBpm);
  const smartBusy = useStudioStore((s) => s.smartBusy);
  const dispatch = useStudioStore((s) => s.dispatch);
  const setShowAiModal = useStudioStore((s) => s.setShowAiModal);
  const runRemoveSilences = useStudioStore((s) => s.runRemoveSilences);
  const runSplitOnScenes = useStudioStore((s) => s.runSplitOnScenes);
  const runDetectBeats = useStudioStore((s) => s.runDetectBeats);

  const selectedClipId = envelope?.state.selected_clip_id ?? null;
  const selectedClip =
    selectedClipId && envelope
      ? envelope.state.clips.find((c) => c.id === selectedClipId) ?? null
      : null;
  const selectedAsset =
    selectedClip && selectedClip.kind.type === "media" && envelope
      ? envelope.state.assets.find(
          (a) => a.id === (selectedClip.kind as { type: "media"; asset_id: string }).asset_id,
        ) ?? null
      : null;
  const selectedTrack =
    selectedClip && envelope
      ? envelope.state.tracks.find((t) => t.id === selectedClip.track_id) ?? null
      : null;
  const isPureAudioClip =
    selectedClip?.kind.type === "media" &&
    (selectedAsset?.kind === "audio" || selectedTrack?.kind === "audio");

  const prevSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedClipId === prevSelectedIdRef.current) return;
    prevSelectedIdRef.current = selectedClipId;
    if (!selectedClip) return;

    if (!chatSending) {
      setInspectorMode("inspector");
    }
    if (isPureAudioClip) {
      setMediaTab("audio");
    } else if (selectedClip.kind.type === "media" && mediaTab === "audio") {
      setMediaTab("transform");
    }
  }, [selectedClipId, selectedClip, isPureAudioClip, chatSending, mediaTab, setInspectorMode, setMediaTab]);

  if (!envelope) return null;

  const updateTransform = (patch: Partial<Transform>) => {
    if (!selectedClip) return;
    dispatch({
      command: "set_clip_transform",
      clip_id: selectedClip.id,
      transform: { ...selectedClip.transform, ...patch },
    });
  };

  const updateColor = (patch: Partial<ColorGrade>) => {
    if (!selectedClip) return;
    dispatch({
      command: "set_clip_color",
      clip_id: selectedClip.id,
      color: { ...selectedClip.color, ...patch },
    });
  };

  const updateChroma = (patch: Partial<ChromaKey>) => {
    if (!selectedClip) return;
    dispatch({
      command: "set_clip_chroma_key",
      clip_id: selectedClip.id,
      chroma_key: { ...selectedClip.chroma_key, ...patch },
    });
  };

  const updateMask = (patch: Partial<MaskConfig>) => {
    if (!selectedClip) return;
    dispatch({
      command: "set_clip_mask",
      clip_id: selectedClip.id,
      mask: { ...selectedClip.mask, ...patch },
    });
  };

  const addKeyframeAtPlayhead = () => {
    if (!selectedClip) return;
    const localTime = Math.max(
      0,
      Math.min(selectedClip.duration_sec, playheadSec - selectedClip.start_sec),
    );
    const kf: Keyframe = {
      time_sec: Math.round(localTime * 1000) / 1000,
      x: selectedClip.transform.x,
      y: selectedClip.transform.y,
      scale: selectedClip.transform.scale,
      rotation_deg: selectedClip.transform.rotation_deg,
      opacity: selectedClip.transform.opacity,
      easing: "ease_in_out",
    };
    dispatch({ command: "upsert_keyframe", clip_id: selectedClip.id, keyframe: kf });
  };

  const handleLoadCubeFile = async () => {
    if (!selectedClip) return;
    const path = await pickLutFilePath();
    if (!path) return;
    updateColor({ lut_path: path, lut_intensity: 1.0 });
  };

  const renderTransformControls = (clip: Clip) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-[var(--text-primary)]">Transform</span>
          <InfoTip
            title="Spatial Transform"
            description="Controls clip position, zoom scale, rotation, mirror flips, opacity, and compositing blend mode inside the GPU frame."
          />
        </div>
        <button
          type="button"
          onClick={() =>
            updateTransform({
              x: 0,
              y: 0,
              scale: 1,
              rotation_deg: 0,
              flip_h: false,
              flip_v: false,
              opacity: 1,
              blend_mode: "normal",
            })
          }
          className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center gap-1 transition-colors"
        >
          <ArrowCounterClockwise size={12} /> Reset
        </button>
      </div>

      <StudioSlider
        label="Position X"
        info="Moves the clip horizontally across the canvas (-1 left edge to +1 right edge)."
        value={clip.transform.x}
        defaultValue={0}
        min={-1}
        max={1}
        step={0.01}
        bipolar
        onChange={(v) => updateTransform({ x: v })}
      />
      <StudioSlider
        label="Position Y"
        info="Moves the clip vertically across the canvas (-1 top edge to +1 bottom edge)."
        value={clip.transform.y}
        defaultValue={0}
        min={-1}
        max={1}
        step={0.01}
        bipolar
        onChange={(v) => updateTransform({ y: v })}
      />
      <StudioSlider
        label="Scale"
        info="Uniform zoom factor around the clip center. Combine with keyframes for smooth Ken Burns or punch-in cuts."
        value={clip.transform.scale}
        defaultValue={1}
        min={0.1}
        max={3}
        step={0.02}
        suffix="x"
        onChange={(v) => updateTransform({ scale: v })}
      />
      <StudioSlider
        label="Rotation"
        info="Rotates the clip clockwise or counter-clockwise in degrees."
        value={clip.transform.rotation_deg}
        defaultValue={0}
        min={-180}
        max={180}
        step={1}
        suffix="°"
        bipolar
        onChange={(v) => updateTransform({ rotation_deg: v })}
      />
      <StudioSlider
        label="Opacity"
        info="Controls transparency of the layer from invisible (0.00) to fully opaque (1.00)."
        value={clip.transform.opacity}
        defaultValue={1}
        min={0}
        max={1}
        step={0.01}
        onChange={(v) => updateTransform({ opacity: v })}
      />

      <div className="grid grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          onClick={() => updateTransform({ flip_h: !clip.transform.flip_h })}
          className={`h-8 rounded-[7px] text-[11.5px] font-medium border transition-colors ${
            clip.transform.flip_h
              ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
              : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          Flip Horizontal
        </button>
        <button
          type="button"
          onClick={() => updateTransform({ flip_v: !clip.transform.flip_v })}
          className={`h-8 rounded-[7px] text-[11.5px] font-medium border transition-colors ${
            clip.transform.flip_v
              ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
              : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          Flip Vertical
        </button>
      </div>

      {clip.kind.type === "media" && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <label className="text-[11.5px] text-[var(--text-secondary)]">Blend Mode</label>
            <InfoTip
              title="GPU Blend Mode"
              description="Defines how an overlay layer blends with footage underneath: Screen removes blacks (great for light leaks), Multiply darkens, Overlay boosts contrast."
            />
          </div>
          <select
            value={clip.transform.blend_mode}
            onChange={(e) => updateTransform({ blend_mode: e.target.value })}
            className="w-full h-8 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
          >
            {BLEND_MODES.map((m) => (
              <option key={m} value={m}>
                {m.charAt(0).toUpperCase() + m.slice(1)}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Keyframe Controls */}
      <div className="pt-3.5 border-t border-[var(--border-subtle)] space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Diamond size={13} weight="fill" className="text-[var(--accent)]" />
            <span className="text-xs font-semibold text-[var(--text-primary)]">Keyframes</span>
            <InfoTip
              title="Motion Keyframes"
              description="Animate position, scale, rotation, and opacity over time with smooth ease-in-out interpolation. Diamonds appear along the bottom of the clip on the timeline."
            />
          </div>
          <button
            type="button"
            onClick={addKeyframeAtPlayhead}
            className="h-7 px-2.5 rounded-[6px] bg-[var(--accent-soft)] hover:bg-[var(--accent)]/25 border border-[var(--accent-border)] text-[var(--accent)] text-[11px] font-medium transition-colors"
          >
            Set Keyframe
          </button>
        </div>

        {clip.keyframes.length === 0 ? (
          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            Move the playhead inside the clip, tweak transform sliders, and click Set Keyframe to animate.
          </p>
        ) : (
          <div className="space-y-1.5">
            {clip.keyframes.map((kf) => (
              <div
                key={kf.time_sec}
                className="flex items-center justify-between px-2.5 py-1.5 rounded-[7px] bg-[var(--bg-base)] border border-[var(--border-subtle)] text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => onJumpToTime(clip.start_sec + kf.time_sec)}
                  className="text-left text-[var(--text-primary)] hover:text-[var(--accent)] font-mono tabular-nums transition-colors"
                >
                  {kf.time_sec.toFixed(2)}s · {kf.scale.toFixed(2)}x · {Math.round(kf.opacity * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatch({ command: "remove_keyframe", clip_id: clip.id, time_sec: kf.time_sec })
                  }
                  className="text-[var(--text-muted)] hover:text-[#F08080] p-0.5 transition-colors"
                >
                  <Trash size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderColorAndLut = (clip: Clip) => {
    const activeLut = clip.color.lut_path || "";
    const lutDisplayName = activeLut.startsWith("builtin:")
      ? BUILTIN_LUTS.find((b) => b.id === activeLut)?.label || activeLut
      : activeLut
        ? activeLut.split(/[\\/]/).pop()
        : "None";

    return (
      <div className="space-y-4">
        <div className="space-y-2.5 pb-3.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-[var(--text-primary)]">3D Cinema LUT</span>
              <InfoTip
                title="Hardware 3D LUTs"
                description="Applies real trilinear 3D color lookup tables on the GPU (WebGL2 sampler3D). Pick a built-in look or import any DaVinci/Adobe .cube file."
              />
            </div>
            <button
              type="button"
              onClick={handleLoadCubeFile}
              className="h-7 px-2 rounded-[6px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)] flex items-center gap-1 transition-colors"
            >
              <FolderOpen size={12} className="text-[var(--accent)]" /> Load .cube
            </button>
          </div>

          <div className="text-[11px] text-[var(--text-muted)] truncate">
            Active: <span className="text-[var(--text-secondary)]">{lutDisplayName}</span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => updateColor({ lut_path: null })}
              className={`px-2.5 py-1.5 rounded-[7px] text-[11px] border text-left transition-colors ${
                !activeLut
                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                  : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              None
            </button>
            {BUILTIN_LUTS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => updateColor({ lut_path: preset.id, lut_intensity: 0.85 })}
                className={`px-2.5 py-1.5 rounded-[7px] text-[11px] border text-left truncate transition-colors ${
                  activeLut === preset.id
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                    : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {activeLut && (
            <StudioSlider
              label="LUT Intensity"
              info="Blends between the ungraded frame (0.00) and full 3D LUT strength (1.00)."
              value={clip.color.lut_intensity}
              defaultValue={1}
              min={0}
              max={1}
              step={0.02}
              onChange={(v) => updateColor({ lut_intensity: v })}
            />
          )}
        </div>

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[var(--text-primary)]">Color Grade</span>
            <InfoTip
              title="Real-Time GPU Color Grade"
              description="Every slider executes in the unified WebGL2 fragment shader so your preview and exported MP4 match pixel-for-pixel."
            />
          </div>
          <button
            type="button"
            onClick={() =>
              updateColor({
                brightness: 0,
                contrast: 0,
                saturation: 0,
                exposure: 0,
                temperature: 0,
                tint: 0,
                vignette: 0,
                sharpen: 0,
              })
            }
            className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center gap-1 transition-colors"
          >
            <ArrowCounterClockwise size={12} /> Reset
          </button>
        </div>

        <StudioSlider label="Exposure" info="Photographic stop adjustment multiplying scene luminance." value={clip.color.exposure} defaultValue={0} min={-1.5} max={1.5} step={0.02} bipolar onChange={(v) => updateColor({ exposure: v })} />
        <StudioSlider label="Brightness" info="Linearly lifts or lowers shadow and midtone levels." value={clip.color.brightness} defaultValue={0} min={-0.5} max={0.5} step={0.01} bipolar onChange={(v) => updateColor({ brightness: v })} />
        <StudioSlider label="Contrast" info="Expands or compresses tonal separation around middle gray." value={clip.color.contrast} defaultValue={0} min={-0.6} max={0.8} step={0.01} bipolar onChange={(v) => updateColor({ contrast: v })} />
        <StudioSlider label="Saturation" info="Increases color richness or desaturates toward monochrome (-1.00)." value={clip.color.saturation} defaultValue={0} min={-1} max={1} step={0.02} bipolar onChange={(v) => updateColor({ saturation: v })} />
        <StudioSlider
          label="Temperature"
          info="Shifts white balance cooler (blue) or warmer (amber)."
          value={clip.color.temperature}
          defaultValue={0}
          min={-1}
          max={1}
          step={0.02}
          bipolar
          trackGradient="linear-gradient(90deg, #6EA8E8 0%, #C8CED8 50%, #F0AE68 100%)"
          onChange={(v) => updateColor({ temperature: v })}
        />
        <StudioSlider
          label="Tint"
          info="Balances green-to-magenta color cast."
          value={clip.color.tint}
          defaultValue={0}
          min={-1}
          max={1}
          step={0.02}
          bipolar
          trackGradient="linear-gradient(90deg, #6FD48D 0%, #C8CED8 50%, #D97BE0 100%)"
          onChange={(v) => updateColor({ tint: v })}
        />
        <StudioSlider label="Sharpen" info="GPU unsharp mask enhancing micro-contrast and edge detail." value={clip.color.sharpen} defaultValue={0} min={0} max={1} step={0.02} onChange={(v) => updateColor({ sharpen: v })} />
        <StudioSlider label="Vignette" info="Softly darkens the outer corners to focus attention toward the subject." value={clip.color.vignette} defaultValue={0} min={0} max={1} step={0.02} onChange={(v) => updateColor({ vignette: v })} />
      </div>
    );
  };

  const renderChromaAndMask = (clip: Clip) => (
    <div className="space-y-5">
      <div className="space-y-3 pb-4 border-b border-[var(--border-subtle)]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[var(--text-primary)]">GPU Chroma Key</span>
            <InfoTip
              title="Real-Time YCbCr Chroma Key"
              description="Keys out green screens, blue screens, or any custom backdrop color in real time on the GPU with automatic edge spill desaturation."
            />
          </div>
          <button
            type="button"
            onClick={() => updateChroma({ enabled: !clip.chroma_key.enabled })}
            className={`px-2.5 py-1 rounded-[6px] text-[11px] font-medium border transition-colors ${
              clip.chroma_key.enabled
                ? "bg-[#46B881]/15 text-[#6AD19E] border-[#46B881]/45"
                : "bg-[var(--bg-base)] text-[var(--text-muted)] border-[var(--border-subtle)]"
            }`}
          >
            {clip.chroma_key.enabled ? "Active" : "Off"}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] text-[var(--text-secondary)]">Key Color</span>
          <div className="flex items-center gap-1.5">
            {["#00FF00", "#0000FF"].map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => updateChroma({ enabled: true, key_color: hex })}
                className="w-5 h-5 rounded-[5px] border border-white/25"
                style={{ backgroundColor: hex }}
                title={hex === "#00FF00" ? "Green Screen" : "Blue Screen"}
              />
            ))}
            <input
              type="color"
              value={clip.chroma_key.key_color}
              onChange={(e) => updateChroma({ enabled: true, key_color: e.target.value })}
              className="w-7 h-6 bg-transparent cursor-pointer"
            />
          </div>
        </div>

        <StudioSlider label="Similarity" info="How close a pixel's chroma must be to the key color to become transparent." value={clip.chroma_key.similarity} defaultValue={0.32} min={0.05} max={0.75} step={0.01} onChange={(v) => updateChroma({ similarity: v })} />
        <StudioSlider label="Edge Smoothness" info="Feathers the alpha transition around hair and subject outlines." value={clip.chroma_key.smoothness} defaultValue={0.08} min={0.01} max={0.4} step={0.01} onChange={(v) => updateChroma({ smoothness: v })} />
        <StudioSlider label="Spill Suppression" info="Neutralizes green/blue color bounce along subject edges." value={clip.chroma_key.spill_suppression} defaultValue={0.5} min={0} max={1} step={0.02} onChange={(v) => updateChroma({ spill_suppression: v })} />
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[var(--text-primary)]">Geometric Mask</span>
            <InfoTip
              title="Feathered SDF Masks"
              description="Crops the layer into a crisp or softly feathered shape (Circle, Rectangle, Split Screen, Filmstrip, or Heart) for picture-in-picture and creative reveals."
            />
          </div>
          <button
            type="button"
            onClick={() => updateMask({ invert: !clip.mask.invert })}
            className={`px-2 py-0.5 rounded-[5px] text-[11px] border transition-colors ${
              clip.mask.invert
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-muted)]"
            }`}
          >
            Invert
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {MASK_SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              onClick={() => updateMask({ shape })}
              className={`py-1.5 rounded-[6px] text-[11px] border capitalize transition-colors ${
                clip.mask.shape === shape
                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                  : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {shape}
            </button>
          ))}
        </div>

        {clip.mask.shape !== "none" && (
          <div className="space-y-3 pt-1">
            <StudioSlider label="Width" info="Horizontal extent of the mask shape." value={clip.mask.width} defaultValue={0.7} min={0.05} max={1.5} step={0.02} onChange={(v) => updateMask({ width: v })} />
            <StudioSlider label="Height" info="Vertical extent of the mask shape." value={clip.mask.height} defaultValue={0.7} min={0.05} max={1.5} step={0.02} onChange={(v) => updateMask({ height: v })} />
            <StudioSlider label="Center X" info="Horizontal mask center offset." value={clip.mask.center_x} defaultValue={0} min={-1} max={1} step={0.02} bipolar onChange={(v) => updateMask({ center_x: v })} />
            <StudioSlider label="Center Y" info="Vertical mask center offset." value={clip.mask.center_y} defaultValue={0} min={-1} max={1} step={0.02} bipolar onChange={(v) => updateMask({ center_y: v })} />
            <StudioSlider label="Rotation" info="Rotates the mask boundary in degrees." value={clip.mask.rotation_deg} defaultValue={0} min={-180} max={180} step={1} suffix="°" bipolar onChange={(v) => updateMask({ rotation_deg: v })} />
            <StudioSlider label="Feather" info="Softens the mask edge for smooth seamless blending." value={clip.mask.feather} defaultValue={0} min={0} max={1} step={0.02} onChange={(v) => updateMask({ feather: v })} />
          </div>
        )}
      </div>
    </div>
  );

  const renderTransitionControls = (clip: Clip) => {
    const active = clip.transition_out;
    const activeDur = active?.duration_sec ?? 0.8;
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Outgoing Transition
            </span>
            <InfoTip
              title="GLSL Dual-Texture Transitions"
              description="Blends the end of this clip into the next clip on the same track using GPU shaders (renders identically in preview and MP4 export)."
            />
          </div>
          {active && (
            <button
              type="button"
              onClick={() =>
                dispatch({ command: "set_clip_transition", clip_id: clip.id, transition: null })
              }
              className="text-[11px] text-[var(--text-muted)] hover:text-[#F08080] transition-colors"
            >
              Clear
            </button>
          )}
        </div>

        {active && (
          <StudioSlider
            label="Duration"
            info="How long the transition takes at the outgoing cut of this clip."
            value={activeDur}
            defaultValue={0.8}
            min={0.2}
            max={Math.min(3.0, Math.max(0.5, clip.duration_sec * 0.85))}
            step={0.05}
            suffix="s"
            onChange={(v) =>
              dispatch({
                command: "set_clip_transition",
                clip_id: clip.id,
                transition: {
                  transition_id: active.transition_id,
                  duration_sec: v,
                  params: active.params || {},
                },
              })
            }
          />
        )}

        <div className="grid grid-cols-2 gap-1.5">
          {TRANSITION_PRESETS.map((tr) => {
            const isSelected = active?.transition_id === tr.id;
            return (
              <button
                key={tr.id}
                type="button"
                onClick={() =>
                  dispatch({
                    command: "set_clip_transition",
                    clip_id: clip.id,
                    transition: {
                      transition_id: tr.id,
                      duration_sec: activeDur,
                      params: {},
                    },
                  })
                }
                className={`px-2.5 py-2 rounded-[7px] text-left border transition-colors ${
                  isSelected
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                    : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                }`}
              >
                <div className="text-[11px] font-medium truncate">{tr.label}</div>
                <div className="text-[9.5px] text-[var(--text-muted)]">{tr.category}</div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderAudioAndSpeed = (clip: Clip) => {
    if (clip.kind.type !== "media") return null;
    const mk = clip.kind;
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-[var(--text-primary)]">Audio & Timing</span>
          <InfoTip
            title="Audio Mixing & Retiming"
            description="Volume, fade ramps, speed, and reverse apply both during real-time playback and inside FFmpeg's multi-track AAC audio mix on export."
          />
        </div>

        <StudioSlider
          label="Volume"
          info="Gain multiplier for this clip (0.00 = muted, 1.00 = original, 2.00 = +6dB boost)."
          value={mk.volume}
          defaultValue={1}
          min={0}
          max={2}
          step={0.05}
          suffix="x"
          onChange={(v) => dispatch({ command: "set_clip_audio", clip_id: clip.id, volume: v })}
        />
        <StudioSlider
          label="Fade In"
          info="Smooth audio fade-in duration at the start of the clip."
          value={mk.fade_in_sec}
          defaultValue={0}
          min={0}
          max={Math.max(0.5, clip.duration_sec * 0.5)}
          step={0.05}
          suffix="s"
          onChange={(v) =>
            dispatch({ command: "set_clip_audio", clip_id: clip.id, fade_in_sec: v })
          }
        />
        <StudioSlider
          label="Fade Out"
          info="Smooth audio fade-out duration at the end of the clip."
          value={mk.fade_out_sec}
          defaultValue={0}
          min={0}
          max={Math.max(0.5, clip.duration_sec * 0.5)}
          step={0.05}
          suffix="s"
          onChange={(v) =>
            dispatch({ command: "set_clip_audio", clip_id: clip.id, fade_out_sec: v })
          }
        />

        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
          <StudioSlider
            label="Playback Speed"
            info="Retimes video and pitch-corrected audio from 0.25x slow-motion up to 4.00x timelapse."
            value={mk.speed}
            defaultValue={1}
            min={0.25}
            max={4}
            step={0.05}
            suffix="x"
            onChange={(v) => dispatch({ command: "set_clip_speed", clip_id: clip.id, speed: v })}
          />
          <button
            type="button"
            onClick={() =>
              dispatch({
                command: "set_clip_speed",
                clip_id: clip.id,
                speed: mk.speed,
                reversed: !mk.reversed,
              })
            }
            className={`w-full h-8 rounded-[7px] text-xs font-medium border transition-colors ${
              mk.reversed
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {mk.reversed ? "Reversed Playback: Active" : "Reverse Clip"}
          </button>
        </div>

        {/* Smart Cut Tools */}
        <div className="pt-3.5 border-t border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Faders size={13} className="text-[var(--text-secondary)]" />
              <span className="text-xs font-semibold text-[var(--text-primary)]">Smart Cut Tools</span>
              <InfoTip
                title="FFmpeg Smart Analysis"
                description="Powered by the exact same Rust analysis engine exposed to AI agents via MCP. Every smart edit is a single undoable checkpoint."
              />
            </div>
            {lastBpm && (
              <span className="text-[10.5px] font-mono text-[var(--text-secondary)]">{lastBpm} BPM</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={smartBusy !== null}
              onClick={() => runRemoveSilences(clip)}
              className="flex-1 h-8 px-2.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 border border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center justify-center gap-1.5 transition-colors"
            >
              <Scissors size={13} className="text-[var(--text-secondary)]" />
              <span>{smartBusy === "silence" ? "Analyzing audio..." : "Auto-Remove Silences"}</span>
            </button>
            <InfoTip
              title="Auto-Remove Silences"
              description="Detects silent dead-air pauses below -35 dB and packs all remaining speech segments tightly end-to-end in one undoable batch."
            />
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={smartBusy !== null}
              onClick={() => runSplitOnScenes(clip)}
              className="flex-1 h-8 px-2.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 border border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center justify-center gap-1.5 transition-colors"
            >
              <Scissors size={13} className="text-[var(--text-secondary)]" />
              <span>{smartBusy === "scenes" ? "Detecting cuts..." : "Split on Scene Cuts"}</span>
            </button>
            <InfoTip
              title="Split on Scene Cuts"
              description="Uses FFmpeg visual scene change detection to automatically slice a continuous video into individual shot clips."
            />
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={smartBusy !== null}
              onClick={() => runDetectBeats(clip)}
              className="flex-1 h-8 px-2.5 rounded-[4px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-40 border border-[var(--border-subtle)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center justify-center gap-1.5 transition-colors"
            >
              <Waveform size={13} className="text-[var(--text-secondary)]" />
              <span>{smartBusy === "beats" ? "Detecting beats..." : "Detect Beats"}</span>
            </button>
            {beatMarkers.length > 0 && (
              <button
                type="button"
                onClick={() => setBeatMarkers([], null)}
                className="h-8 px-2.5 rounded-[4px] bg-[var(--bg-base)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] transition-colors"
              >
                Clear
              </button>
            )}
            <InfoTip
              title="Audio Beat Detection"
              description="Analyzes audio onset flux to estimate BPM and place magnetic beat markers along the timeline ruler so clips snap directly to the rhythm."
            />
          </div>
        </div>
      </div>
    );
  };

  const renderTextControls = (clip: Clip) => {
    if (clip.kind.type !== "text") return null;
    const tk = clip.kind;
    return (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <label className="text-[11.5px] text-[var(--text-secondary)]">Text Content</label>
            <InfoTip title="Text Content" description="Supports multi-line titles and captions rendered cleanly at full export resolution." />
          </div>
          <textarea
            rows={3}
            value={tk.content}
            onChange={(e) =>
              dispatch({ command: "update_text_clip", clip_id: clip.id, content: e.target.value })
            }
            className="w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <label className="text-[11.5px] text-[var(--text-secondary)]">Font Family</label>
            <InfoTip title="Typography" description="Select the typeface used for this title clip." />
          </div>
          <select
            value={tk.font_family || "Geist Variable"}
            onChange={(e) =>
              dispatch({
                command: "update_text_clip",
                clip_id: clip.id,
                font_family: e.target.value,
              })
            }
            className="w-full h-8 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:outline-none"
          >
            {FONT_FAMILIES.map((f) => (
              <option key={f} value={f}>
                {f.replace(" Variable", "")}
              </option>
            ))}
          </select>
        </div>

        <StudioSlider
          label="Font Size"
          info="Scales proportionally with project resolution so 720p, 1080p, and 4K exports match."
          value={tk.font_size}
          defaultValue={54}
          min={18}
          max={160}
          step={1}
          suffix="px"
          onChange={(v) => dispatch({ command: "update_text_clip", clip_id: clip.id, font_size: v })}
        />

        <StudioSlider
          label="Outline Stroke"
          info="Adds a crisp dark outline around lettering for legibility over bright footage."
          value={tk.stroke_width || 0}
          defaultValue={0}
          min={0}
          max={10}
          step={0.5}
          suffix="px"
          onChange={(v) =>
            dispatch({ command: "update_text_clip", clip_id: clip.id, stroke_width: v })
          }
        />

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[11.5px] text-[var(--text-secondary)] block">Text Color</label>
            <input
              type="color"
              value={tk.color}
              onChange={(e) =>
                dispatch({ command: "update_text_clip", clip_id: clip.id, color: e.target.value })
              }
              className="w-full h-8 bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-[7px] cursor-pointer"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11.5px] text-[var(--text-secondary)] block">Backdrop Pill</label>
            <button
              type="button"
              onClick={() =>
                dispatch({
                  command: "update_text_clip",
                  clip_id: clip.id,
                  bg_color: tk.bg_color ? null : "rgba(11,12,15,0.78)",
                })
              }
              className={`w-full h-8 rounded-[7px] text-xs font-medium border transition-colors ${
                tk.bg_color
                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                  : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              {tk.bg_color ? "Enabled" : "Off"}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <label className="text-[11.5px] text-[var(--text-secondary)]">Kinetic Animation</label>
            <InfoTip
              title="Kinetic Typography"
              description="Procedural frame-accurate text motion including word-by-word bounce, karaoke sweep, wave, glitch split, and cinematic tracking."
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {TEXT_ANIMATIONS.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() =>
                  dispatch({ command: "update_text_clip", clip_id: clip.id, animation: a.id })
                }
                className={`py-1.5 px-2 rounded-[6px] text-[11px] border transition-colors ${
                  tk.animation === a.id
                    ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                    : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {a.label}
              </button>
            ))}
          </div>
        </div>

        <div className="pt-3 border-t border-[var(--border-subtle)]">{renderTransformControls(clip)}</div>
      </div>
    );
  };

  const renderEffectControls = (clip: Clip) => {
    if (clip.kind.type !== "effect") return null;
    const ek = clip.kind;
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-1.5">
          <Aperture size={14} className="text-[var(--text-secondary)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">GPU Shader Effect</span>
          <InfoTip
            title="Full-Frame Shader Pass"
            description="Applies a WebGL2 post-processing shader across all underlying video and overlay tracks for the duration of this effect clip."
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {EFFECT_PRESETS.map((ef) => (
            <button
              key={ef.id}
              type="button"
              onClick={() =>
                dispatch({ command: "update_effect_clip", clip_id: clip.id, effect_id: ef.id })
              }
              className={`py-1.5 px-2.5 rounded-[7px] text-[11px] border text-left transition-colors ${
                ek.effect_id === ef.id
                  ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)] font-medium"
                  : "bg-[var(--bg-base)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {ef.label}
            </button>
          ))}
        </div>

        <StudioSlider
          label="Shader Intensity"
          info="Controls the overall strength or distortion radius of the active GPU shader."
          value={ek.intensity}
          defaultValue={0.85}
          min={0}
          max={2}
          step={0.05}
          onChange={(v) =>
            dispatch({ command: "update_effect_clip", clip_id: clip.id, intensity: v })
          }
        />

        <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
          Drag this effect&apos;s left or right handles on the timeline to stretch or trim it across any clips.
        </p>
      </div>
    );
  };

  const mediaTabs: { id: MediaInspectorTab; label: string; icon: React.ReactNode }[] = [
    { id: "transform", label: "Basic", icon: <SlidersHorizontal size={12} /> },
    { id: "color", label: "Color", icon: <Palette size={12} /> },
    { id: "keymask", label: "Mask", icon: <Selection size={12} /> },
    { id: "transition", label: "Trans", icon: <Shuffle size={12} /> },
    { id: "audio", label: "Audio", icon: <SpeakerHigh size={12} /> },
  ];

  return (
    <aside className="w-[344px] shrink-0 bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] flex flex-col min-h-0 select-none">
      {/* Top 3-Tab Strip: Inspector | AI Chat | Log */}
      <div className="grid grid-cols-3 h-10 border-b border-[var(--border-subtle)] shrink-0">
        <button
          type="button"
          onClick={() => setInspectorMode("inspector")}
          className={`text-[11.5px] font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
            inspectorMode === "inspector"
              ? "border-[var(--accent)] text-[var(--text-primary)]"
              : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          <SlidersHorizontal
            size={13}
            className={inspectorMode === "inspector" ? "text-[var(--accent)]" : ""}
          />
          <span>Inspector</span>
        </button>
        <button
          type="button"
          onClick={() => setInspectorMode("chat")}
          className={`text-[11.5px] font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
            inspectorMode === "chat"
              ? "border-[var(--accent)] text-[var(--text-primary)]"
              : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          <ChatCircleDots
            size={13}
            className={inspectorMode === "chat" ? "text-[var(--accent)]" : ""}
          />
          <span>AI Chat</span>
        </button>
        <button
          type="button"
          onClick={() => setInspectorMode("activity")}
          className={`text-[11.5px] font-medium flex items-center justify-center gap-1.5 border-b-2 transition-colors ${
            inspectorMode === "activity"
              ? "border-[var(--lavender)] text-[var(--text-primary)]"
              : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          <TerminalWindow
            size={13}
            className={inspectorMode === "activity" ? "text-[var(--lavender)]" : ""}
          />
          <span>Log</span>
        </button>
      </div>

      {inspectorMode === "chat" ? (
        <AiChatPanel />
      ) : inspectorMode === "inspector" ? (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          {!selectedClip ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-5 py-12">
              <div className="w-11 h-11 rounded-[12px] bg-[var(--bg-base)] border border-[var(--border-subtle)] flex items-center justify-center mb-3">
                <SlidersHorizontal size={18} className="text-[var(--text-muted)]" />
              </div>
              <p className="text-xs font-medium text-[var(--text-primary)]">No clip selected</p>
              <p className="text-[11px] text-[var(--text-muted)] mt-1 leading-relaxed">
                Click any clip on the timeline to adjust transforms, 3D LUTs, chroma key, masks, transitions, or smart cut tools.
              </p>
            </div>
          ) : (
            <>
              {/* Selected Clip Lightweight Thumbnail Header */}
              <div className="pb-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  {selectedAsset && (
                    <div className="w-12 h-8 rounded-[7px] bg-[var(--bg-base)] border border-[var(--border-subtle)] overflow-hidden shrink-0 flex items-center justify-center">
                      {selectedAsset.kind === "image" || selectedAsset.thumbnail_path ? (
                        <img
                          key={selectedAsset.thumbnail_path || selectedAsset.id}
                          src={thumbUrl(selectedAsset.id, selectedAsset.thumbnail_path || selectedAsset.path)}
                          alt={selectedAsset.name}
                          onLoad={(e) => {
                            e.currentTarget.style.display = "";
                          }}
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                          className="w-full h-full object-cover"
                        />
                      ) : selectedAsset.kind === "video" ? (
                        <FilmStrip size={14} className="text-[var(--text-muted)]" />
                      ) : (
                        <Waveform size={15} className="text-[var(--accent)]" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {selectedClip.name}
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)] font-mono tabular-nums mt-0.5">
                      {selectedClip.start_sec.toFixed(2)}s –{" "}
                      {(selectedClip.start_sec + selectedClip.duration_sec).toFixed(2)}s (
                      {selectedClip.duration_sec.toFixed(2)}s)
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => dispatch({ command: "delete_clip", clip_id: selectedClip.id })}
                  className="p-1.5 rounded-[8px] bg-[var(--bg-base)] hover:bg-[var(--danger)]/15 border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-red-300 transition-colors shrink-0"
                  title="Delete clip (Del)"
                >
                  <Trash size={14} />
                </button>
              </div>

              {selectedClip.kind.type === "media" && isPureAudioClip && renderAudioAndSpeed(selectedClip)}

              {selectedClip.kind.type === "media" && !isPureAudioClip && (
                <>
                  <div className="grid grid-cols-5 gap-1 bg-[var(--bg-base)] p-1 rounded-[10px] border border-[var(--border-subtle)]">
                    {mediaTabs.map((t) => {
                      const active = mediaTab === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setMediaTab(t.id)}
                          className={`py-1.5 rounded-[7px] text-[10.5px] font-medium flex flex-col items-center gap-0.5 transition-colors ${
                            active
                              ? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span className={active ? "text-[var(--accent)]" : ""}>{t.icon}</span>
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {mediaTab === "transform" && renderTransformControls(selectedClip)}
                  {mediaTab === "color" && renderColorAndLut(selectedClip)}
                  {mediaTab === "keymask" && renderChromaAndMask(selectedClip)}
                  {mediaTab === "transition" && renderTransitionControls(selectedClip)}
                  {mediaTab === "audio" && renderAudioAndSpeed(selectedClip)}
                </>
              )}

              {selectedClip.kind.type === "text" && renderTextControls(selectedClip)}
              {selectedClip.kind.type === "effect" && renderEffectControls(selectedClip)}
            </>
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowAiModal(true)}
                className="h-8 px-2.5 rounded-[7px] bg-[var(--accent-soft)] hover:bg-[var(--accent)]/25 border border-[var(--accent-border)] text-[var(--accent)] text-xs font-medium transition-colors"
              >
                Connect AI Agent
              </button>
              <InfoTip
                title="Live Co-Editing Feed"
                description="Tracks every edit performed by you or any connected AI agent in real time with actor attribution and one-click AI rollback."
              />
            </div>
            <button
              type="button"
              disabled={!envelope.can_undo_ai}
              onClick={() => dispatch({ command: "undo_last_ai_action" })}
              className="h-8 px-2.5 rounded-[7px] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-35 border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] transition-colors"
            >
              Undo AI
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {envelope.action_log.length === 0 ? (
              <div className="text-center py-10 px-4">
                <TerminalWindow size={20} className="mx-auto text-[var(--text-muted)] mb-2" />
                <p className="text-xs text-[var(--text-secondary)]">No edits recorded yet</p>
                <p className="text-[11px] text-[var(--text-muted)] mt-1 leading-relaxed">
                  Every timeline action from you or an MCP agent logs here with instant rollback.
                </p>
              </div>
            ) : (
              [...envelope.action_log].reverse().map((entry) => {
                const actor = entry.actor;
                const isAi = actor.type === "ai";
                return (
                  <div
                    key={entry.id}
                    className={`p-2.5 rounded-[5px] border text-xs ${
                      isAi
                        ? "bg-[var(--accent-soft)] border-[var(--accent-border)]"
                        : "bg-[var(--bg-base)] border-[var(--border-subtle)]"
                    }`}
                  >
                    <div className="flex items-center justify-between text-[10px] mb-1">
                      <span
                        className={`flex items-center gap-1 font-medium ${
                          isAi ? "text-[var(--accent)]" : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {isAi ? <TerminalWindow size={12} /> : <User size={12} />}
                        {actor.type === "ai" ? `AI (${actor.client || "MCP"})` : "You"}
                      </span>
                      <span className="text-[var(--text-muted)] font-mono tabular-nums">
                        {new Date(entry.timestamp).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>
                    </div>
                    <div className="text-[var(--text-primary)] leading-snug">{entry.summary}</div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
