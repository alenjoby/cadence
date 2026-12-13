import type { Clip, ProjectState } from "../types";

export interface TransitionPreset {
  id: string;
  label: string;
  category: "Basic" | "Motion" | "Stylized" | "3D";
}

export interface ActiveTransitionInfo {
  fromClip: Clip;
  toClip: Clip | null;
  transitionId: string;
  progress: number;
}

/**
 * Finds the outgoing transition window for `clip` at `timeSec` and pairs it with
 * the next clip on the same track (whether overlapping or butt-cut).
 */
export function resolveClipTransitionAtTime(
  state: ProjectState,
  clip: Clip,
  timeSec: number,
): ActiveTransitionInfo | null {
  const spec = clip.transition_out;
  if (!spec || spec.duration_sec <= 0.02) return null;

  const clipEnd = clip.start_sec + clip.duration_sec;
  const effDur = Math.min(clip.duration_sec * 0.9, Math.max(0.05, spec.duration_sec));
  const transStart = clipEnd - effDur;

  if (timeSec < transStart || timeSec > clipEnd) return null;

  const sameTrack = state.clips
    .filter((c) => c.track_id === clip.track_id && c.id !== clip.id && c.kind.type === "media")
    .sort((a, b) => a.start_sec - b.start_sec);

  const nextClip =
    sameTrack.find((c) => c.start_sec >= clip.start_sec && c.start_sec <= clipEnd + 0.08) ?? null;

  const progress = Math.max(0, Math.min(1, (timeSec - transStart) / Math.max(0.001, effDur)));
  return {
    fromClip: clip,
    toClip: nextClip,
    transitionId: spec.transition_id,
    progress,
  };
}

/**
 * Returns clip IDs that are currently acting as the incoming `toClip` of an active transition
 * so MediaPool preloads/seeks them and the compositor does not double-render them.
 */
export function getActiveTransitionIncomingIds(state: ProjectState, timeSec: number): Set<string> {
  const ids = new Set<string>();
  for (const clip of state.clips) {
    const info = resolveClipTransitionAtTime(state, clip, timeSec);
    if (info?.toClip) {
      ids.add(info.toClip.id);
    }
  }
  return ids;
}

export const TRANSITION_PRESETS: TransitionPreset[] = [
  { id: "crossfade", label: "Cross Dissolve", category: "Basic" },
  { id: "directional_wipe", label: "Directional Wipe", category: "Basic" },
  { id: "circle_open", label: "Iris Reveal", category: "Basic" },
  { id: "cross_zoom", label: "Cross Zoom", category: "Motion" },
  { id: "dreamy_zoom", label: "Dreamy Zoom", category: "Motion" },
  { id: "radial", label: "Radial Sweep", category: "Motion" },
  { id: "swirl", label: "Vortex Swirl", category: "Stylized" },
  { id: "glitch_displace", label: "Glitch Displace", category: "Stylized" },
  { id: "burn", label: "Film Burn", category: "Stylized" },
  { id: "pixelize", label: "Digital Mosaic", category: "Stylized" },
  { id: "cube_spin", label: "3D Cube Spin", category: "3D" },
  { id: "page_curl", label: "3D Doorway", category: "3D" },
];

export function transitionIdToInt(id: string): number {
  switch ((id || "").toLowerCase()) {
    case "crossfade":
    case "dissolve":
      return 1;
    case "directional_wipe":
    case "wipe":
      return 2;
    case "circle_open":
      return 3;
    case "cross_zoom":
    case "zoom_in":
      return 4;
    case "dreamy_zoom":
      return 5;
    case "radial":
      return 6;
    case "swirl":
      return 7;
    case "glitch_displace":
      return 8;
    case "burn":
      return 9;
    case "pixelize":
      return 10;
    case "cube_spin":
      return 11;
    case "page_curl":
      return 12;
    default:
      return 1;
  }
}

export const TRANSITION_FRAG_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uFrom;
uniform sampler2D uTo;
uniform float uProgress;
uniform int uTransitionType;
uniform vec2 uCanvasSize;

const float PI = 3.14159265359;

float rand(vec2 co) {
  return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
}

vec4 sampleClamp(sampler2D tex, vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(0.0, 0.0, 0.0, 1.0);
  }
  return texture(tex, uv);
}

void main() {
  float p = clamp(uProgress, 0.0, 1.0);

  // 1: Crossfade
  if (uTransitionType == 1) {
    outColor = mix(texture(uFrom, vUv), texture(uTo, vUv), smoothstep(0.0, 1.0, p));
    return;
  }

  // 2: Directional Wipe (soft feathered diagonal)
  if (uTransitionType == 2) {
    float proj = dot(vUv - 0.5, normalize(vec2(1.0, 0.25))) + 0.5;
    float m = smoothstep(p - 0.08, p + 0.08, proj);
    outColor = mix(texture(uTo, vUv), texture(uFrom, vUv), m);
    return;
  }

  // 3: Iris Circle Reveal
  if (uTransitionType == 3) {
    float aspect = uCanvasSize.x / max(1.0, uCanvasSize.y);
    vec2 d = (vUv - 0.5) * vec2(aspect, 1.0);
    float radius = length(vec2(aspect * 0.5, 0.5)) * 1.08;
    float dist = length(d) / radius;
    float m = smoothstep(p - 0.05, p + 0.05, dist);
    outColor = mix(texture(uTo, vUv), texture(uFrom, vUv), m);
    return;
  }

  // 4: Cross Zoom (motion-blurred cinema zoom)
  if (uTransitionType == 4) {
    float strength = 0.42 * sin(p * PI);
    vec2 center = vec2(0.5);
    vec4 acc = vec4(0.0);
    float total = 0.0;
    for (int i = 0; i < 10; i++) {
      float t = float(i) / 9.0;
      float scale = 1.0 - strength * t;
      vec2 uv = (vUv - center) * scale + center;
      float w = 1.0 - t * 0.6;
      vec4 c = mix(texture(uFrom, clamp(uv, 0.0, 1.0)), texture(uTo, clamp(uv, 0.0, 1.0)), smoothstep(0.25, 0.75, p));
      acc += c * w;
      total += w;
    }
    outColor = acc / total;
    return;
  }

  // 5: Dreamy Zoom (zoom + soft glow)
  if (uTransitionType == 5) {
    float z = 1.0 + 0.22 * sin(p * PI);
    vec2 uvA = (vUv - 0.5) / z + 0.5;
    vec2 uvB = (vUv - 0.5) * (1.0 + 0.12 * (1.0 - p)) + 0.5;
    vec4 a = texture(uFrom, clamp(uvA, 0.0, 1.0));
    vec4 b = texture(uTo, clamp(uvB, 0.0, 1.0));
    float flash = sin(p * PI) * 0.22;
    outColor = clamp(mix(a, b, smoothstep(0.0, 1.0, p)) + vec4(flash), 0.0, 1.0);
    return;
  }

  // 6: Radial Clock Sweep
  if (uTransitionType == 6) {
    vec2 rp = vUv - 0.5;
    float angle = atan(rp.y, rp.x) + PI;
    float normAngle = angle / (2.0 * PI);
    float m = smoothstep(p - 0.04, p + 0.04, normAngle);
    outColor = mix(texture(uTo, vUv), texture(uFrom, vUv), m);
    return;
  }

  // 7: Vortex Swirl
  if (uTransitionType == 7) {
    vec2 uv = vUv - 0.5;
    float dist = length(uv);
    float radius = 0.75;
    float amt = (1.0 - smoothstep(0.0, radius, dist)) * sin(p * PI) * 5.0;
    float s = sin(amt);
    float c = cos(amt);
    vec2 swUv = mat2(c, -s, s, c) * uv + 0.5;
    outColor = mix(
      texture(uFrom, clamp(swUv, 0.0, 1.0)),
      texture(uTo, clamp(swUv, 0.0, 1.0)),
      smoothstep(0.2, 0.8, p)
    );
    return;
  }

  // 8: Glitch Displace
  if (uTransitionType == 8) {
    float intensity = sin(p * PI);
    float band = floor(vUv.y * 28.0);
    float shift = (rand(vec2(band, floor(p * 18.0))) - 0.5) * 0.18 * intensity;
    vec2 uvA = clamp(vUv + vec2(shift, 0.0), 0.0, 1.0);
    vec2 uvB = clamp(vUv - vec2(shift * 0.6, 0.0), 0.0, 1.0);
    float r = mix(texture(uFrom, clamp(uvA + vec2(0.015 * intensity, 0.0), 0.0, 1.0)).r, texture(uTo, uvB).r, p);
    float g = mix(texture(uFrom, uvA).g, texture(uTo, uvB).g, p);
    float b = mix(texture(uFrom, clamp(uvA - vec2(0.015 * intensity, 0.0), 0.0, 1.0)).b, texture(uTo, uvB).b, p);
    outColor = vec4(r, g, b, 1.0);
    return;
  }

  // 9: Film Burn / Light Flash
  if (uTransitionType == 9) {
    vec4 a = texture(uFrom, vUv);
    vec4 b = texture(uTo, vUv);
    float peak = pow(sin(p * PI), 1.6);
    vec3 warmFlash = vec3(1.0, 0.62, 0.28) * peak * 1.35;
    vec3 mixed = mix(a.rgb, b.rgb, smoothstep(0.25, 0.75, p));
    outColor = vec4(clamp(mixed + warmFlash, 0.0, 1.0), 1.0);
    return;
  }

  // 10: Digital Mosaic Pixelize
  if (uTransitionType == 10) {
    float steps = mix(220.0, 14.0, sin(p * PI));
    vec2 grid = floor(vUv * steps) / steps + (0.5 / steps);
    outColor = mix(texture(uFrom, grid), texture(uTo, grid), smoothstep(0.3, 0.7, p));
    return;
  }

  // 11: 3D Cube Spin
  if (uTransitionType == 11) {
    float persp = 0.7;
    float x = vUv.x;
    if (x < 1.0 - p) {
      float u = x / max(0.001, 1.0 - p);
      float yScale = mix(1.0, 1.0 - persp * 0.25 * p, u);
      vec2 uv = vec2(u, (vUv.y - 0.5) / yScale + 0.5);
      outColor = sampleClamp(uFrom, uv) * mix(1.0, 0.72, p);
    } else {
      float u = (x - (1.0 - p)) / max(0.001, p);
      float yScale = mix(1.0 - persp * 0.25 * (1.0 - p), 1.0, u);
      vec2 uv = vec2(u, (vUv.y - 0.5) / yScale + 0.5);
      outColor = sampleClamp(uTo, uv) * mix(0.72, 1.0, p);
    }
    return;
  }

  // 12: 3D Doorway
  if (uTransitionType == 12) {
    float halfW = 0.5 * (1.0 - p);
    float distCenter = abs(vUv.x - 0.5);
    if (distCenter < halfW) {
      float u = 0.5 + (vUv.x - 0.5) / max(0.001, 1.0 - p);
      float yScale = 1.0 - 0.25 * p * (1.0 - distCenter * 2.0);
      vec2 uv = vec2(u, (vUv.y - 0.5) / yScale + 0.5);
      outColor = sampleClamp(uFrom, uv);
    } else {
      float zoom = 0.88 + 0.12 * p;
      vec2 uv = (vUv - 0.5) / zoom + 0.5;
      outColor = sampleClamp(uTo, uv);
    }
    return;
  }

  outColor = mix(texture(uFrom, vUv), texture(uTo, vUv), p);
}
`;
