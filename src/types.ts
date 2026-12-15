export type Actor =
  | { type: "human" }
  | { type: "ai"; client?: string | null };

export type MediaKind = "video" | "image" | "audio";
export type TrackKind = "video" | "overlay" | "text" | "effect" | "audio";

export interface MediaAsset {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  has_audio: boolean;
  video_codec?: string | null;
  audio_codec?: string | null;
  thumbnail_path?: string | null;
  proxy_path?: string | null;
  proxy_ready: boolean;
  waveform_peaks?: number[];
  beat_times?: number[];
}

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  muted: boolean;
  locked: boolean;
  visible: boolean;
}

export interface Transform {
  x: number;
  y: number;
  scale: number;
  rotation_deg: number;
  flip_h: boolean;
  flip_v: boolean;
  opacity: number;
  blend_mode: string;
  motion_blur?: number;
}

export interface HslAdjust {
  hue: number;
  sat: number;
  lum: number;
}

export interface HslMixer {
  red: HslAdjust;
  orange: HslAdjust;
  yellow: HslAdjust;
  green: HslAdjust;
  aqua: HslAdjust;
  blue: HslAdjust;
  purple: HslAdjust;
  magenta: HslAdjust;
}

export interface ColorGrade {
  brightness: number;
  contrast: number;
  saturation: number;
  exposure: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  vibrance: number;
  clarity: number;
  dehaze: number;
  vignette: number;
  sharpen: number;
  fade: number;
  lut_path?: string | null;
  lut_intensity: number;
  hsl?: HslMixer;
  lift?: [number, number, number];
  gamma?: [number, number, number];
  gain?: [number, number, number];
  luma_curve?: [number, number, number, number, number];
}

export type MaskGeometry =
  | {
      kind: "radial_gradient";
      center_x: number;
      center_y: number;
      radius_x: number;
      radius_y: number;
      rotation_deg: number;
      feather: number;
    }
  | {
      kind: "linear_gradient";
      start_x: number;
      start_y: number;
      end_x: number;
      end_y: number;
      feather: number;
    }
  | {
      kind: "luminance_range";
      min_luma: number;
      max_luma: number;
      smoothness: number;
    }
  | {
      kind: "color_range";
      target_hex: string;
      tolerance: number;
      smoothness: number;
    };

export interface LocalAdjustment {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  saturation: number;
  vibrance: number;
  clarity: number;
  dehaze: number;
  sharpen: number;
}

export interface AdjustmentMask {
  id: string;
  name: string;
  enabled: boolean;
  invert: boolean;
  amount: number;
  geometry: MaskGeometry;
  adjustments: LocalAdjustment;
}

export interface ChromaKey {
  enabled: boolean;
  key_color: string;
  similarity: number;
  smoothness: number;
  spill_suppression: number;
}

export interface MaskConfig {
  shape: string;
  center_x: number;
  center_y: number;
  width: number;
  height: number;
  rotation_deg: number;
  feather: number;
  invert: boolean;
}

export interface TransitionSpec {
  transition_id: string;
  duration_sec: number;
  params: Record<string, number>;
}

export interface Keyframe {
  time_sec: number;
  x: number;
  y: number;
  scale: number;
  rotation_deg: number;
  opacity: number;
  easing: string;
}

export interface SpeedPoint {
  time_norm: number;
  speed: number;
}

export interface DuckRegion {
  start_sec: number;
  end_sec: number;
  gain: number;
}

export interface BuiltinSfxInfo {
  id: string;
  name: string;
  category: string;
  duration_sec: number;
  description: string;
}

export type ClipKind =
  | {
      type: "media";
      asset_id: string;
      source_start_sec: number;
      speed: number;
      speed_points?: SpeedPoint[];
      reversed: boolean;
      volume: number;
      fade_in_sec: number;
      fade_out_sec: number;
      eq_low_db?: number;
      eq_mid_db?: number;
      eq_high_db?: number;
      duck_regions?: DuckRegion[];
    }
  | {
      type: "text";
      content: string;
      subtitle?: string | null;
      template_id?: string | null;
      accent_color?: string | null;
      letter_spacing?: number | null;
      font_family: string;
      font_size: number;
      color: string;
      stroke_color: string;
      stroke_width: number;
      bg_color?: string | null;
      animation: string;
    }
  | {
      type: "effect";
      effect_id: string;
      intensity: number;
      params: Record<string, number>;
    }
  | {
      type: "adjustment";
    };

export interface Clip {
  id: string;
  track_id: string;
  name: string;
  start_sec: number;
  duration_sec: number;
  kind: ClipKind;
  transform: Transform;
  color: ColorGrade;
  chroma_key: ChromaKey;
  mask: MaskConfig;
  adjustment_masks?: AdjustmentMask[];
  transition_out?: TransitionSpec | null;
  keyframes: Keyframe[];
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  background_color: string;
}

export interface ActionLogEntry {
  id: string;
  timestamp: string;
  actor: Actor;
  command_name: string;
  summary: string;
  batch_id?: string | null;
}

export interface ProjectState {
  id: string;
  name: string;
  revision: number;
  playhead_sec: number;
  zoom_px_per_sec: number;
  selected_clip_id?: string | null;
  settings: ProjectSettings;
  assets: MediaAsset[];
  tracks: Track[];
  clips: Clip[];
}

export interface StateEnvelope {
  state: ProjectState;
  can_undo: boolean;
  can_redo: boolean;
  can_undo_ai: boolean;
  action_log: ActionLogEntry[];
}

export interface AiConnectionInfo {
  http_endpoint: string;
  mcp_http_endpoint: string;
  ws_endpoint: string;
  mcp_binary_hint: string;
  ffmpeg_version?: string | null;
  ffprobe_version?: string | null;
  claude_mcp_config: Record<string, unknown>;
}

export interface StartExportRequest {
  output_path: string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
}

export interface StartExportResponse {
  job_id: string;
  output_path: string;
  width: number;
  height: number;
  fps: number;
  total_frames: number;
  duration_sec: number;
  encoder?: string;
}

export interface FinishExportResponse {
  output_path: string;
  size_bytes: number;
  frames_written: number;
  encoder?: string;
}
