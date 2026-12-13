import { fetchCubeLutText } from "../api";
import type { Clip, ProjectState, Transform } from "../types";
import { buildBuiltinLut, parseCubeLut, type ParsedLut3D } from "./lutParser";
import type { MediaPool } from "./mediaPool";
import {
  getActiveTransitionIncomingIds,
  resolveClipTransitionAtTime,
  TRANSITION_FRAG_SHADER,
  transitionIdToInt,
} from "./transitions";

export interface EvaluatedTransform {
  x: number;
  y: number;
  scale: number;
  rotation_deg: number;
  flip_h: boolean;
  flip_v: boolean;
  opacity: number;
  blend_mode: string;
}

function applyEasing(t: number, easing: string): number {
  const c = Math.max(0, Math.min(1, t));
  if (easing === "ease_in") return c * c;
  if (easing === "ease_out") return 1 - (1 - c) * (1 - c);
  if (easing === "ease_in_out") return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
  return c;
}

export function evaluateClipTransform(clip: Clip, localTimeSec: number): EvaluatedTransform {
  const base: Transform = clip.transform;
  const kfs = clip.keyframes || [];
  if (kfs.length === 0) {
    return { ...base };
  }
  const sorted = [...kfs].sort((a, b) => a.time_sec - b.time_sec);
  if (localTimeSec <= sorted[0].time_sec) {
    const k = sorted[0];
    return {
      ...base,
      x: k.x,
      y: k.y,
      scale: k.scale,
      rotation_deg: k.rotation_deg,
      opacity: k.opacity,
    };
  }
  const last = sorted[sorted.length - 1];
  if (localTimeSec >= last.time_sec) {
    return {
      ...base,
      x: last.x,
      y: last.y,
      scale: last.scale,
      rotation_deg: last.rotation_deg,
      opacity: last.opacity,
    };
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (localTimeSec >= a.time_sec && localTimeSec <= b.time_sec) {
      const span = Math.max(0.0001, b.time_sec - a.time_sec);
      const u = applyEasing((localTimeSec - a.time_sec) / span, b.easing || a.easing || "ease_in_out");
      return {
        ...base,
        x: a.x + (b.x - a.x) * u,
        y: a.y + (b.y - a.y) * u,
        scale: a.scale + (b.scale - a.scale) * u,
        rotation_deg: a.rotation_deg + (b.rotation_deg - a.rotation_deg) * u,
        opacity: a.opacity + (b.opacity - a.opacity) * u,
      };
    }
  }
  return { ...base };
}

function hexToRgb01(hex: string): [number, number, number] {
  const clean = (hex || "#000000").replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    return [r || 0, g || 0, b || 0];
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [0, 0, 0];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function blendModeToInt(mode: string): number {
  switch ((mode || "normal").toLowerCase()) {
    case "screen":
      return 1;
    case "multiply":
      return 2;
    case "overlay":
      return 3;
    case "lighten":
      return 4;
    case "darken":
      return 5;
    default:
      return 0;
  }
}

function maskShapeToInt(shape: string): number {
  switch ((shape || "none").toLowerCase()) {
    case "circle":
      return 1;
    case "rectangle":
      return 2;
    case "split":
      return 3;
    case "filmstrip":
      return 4;
    case "heart":
      return 5;
    default:
      return 0;
  }
}

function effectIdToInt(id: string): number {
  switch ((id || "").toLowerCase()) {
    case "rgb_glitch":
      return 1;
    case "vhs":
      return 2;
    case "bloom":
      return 3;
    case "blur":
      return 4;
    case "vignette":
      return 5;
    case "grain":
      return 6;
    case "neon_edge":
      return 7;
    case "radial_blur":
      return 8;
    case "fisheye":
      return 9;
    case "chromatic":
      return 10;
    case "prism":
      return 11;
    case "crt":
      return 12;
    case "halation":
      return 13;
    default:
      return 0;
  }
}

const VERTEX_SHADER = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const LAYER_FRAG_SHADER = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBackdrop;
uniform sampler2D uSource;
uniform sampler3D uLutTex;

uniform vec2 uCanvasSize;
uniform vec2 uSourceSize;
uniform vec2 uTranslate;     // normalized -1..1
uniform float uScale;
uniform float uRotation;     // radians
uniform vec2 uFlip;          // 1.0 or -1.0
uniform float uOpacity;
uniform int uBlendMode;

// Color grade
uniform float uExposure;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;
uniform float uTint;
uniform float uVignette;
uniform float uSharpen;

// 3D LUT
uniform int uHasLut;
uniform float uLutSize;
uniform float uLutIntensity;

// Chroma Key
uniform int uChromaEnabled;
uniform vec3 uChromaColor;
uniform float uChromaSim;
uniform float uChromaSmooth;
uniform float uChromaSpill;

// Geometric Mask
uniform int uMaskShape;
uniform vec2 uMaskCenter;
uniform vec2 uMaskSize;
uniform float uMaskRot;
uniform float uMaskFeather;
uniform int uMaskInvert;

vec2 toCbCr(vec3 c) {
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  return vec2(cb, cr);
}

float sdHeart(vec2 p) {
  p.x = abs(p.x);
  p.y += 0.35;
  if (p.y + p.x > 1.0) {
    return sqrt(dot(p - vec2(0.25, 0.75), p - vec2(0.25, 0.75))) - 0.35355;
  }
  return sqrt(min(
    dot(p - vec2(0.0, 1.0), p - vec2(0.0, 1.0)),
    dot(p - 0.5 * max(p.x + p.y, 0.0), p - 0.5 * max(p.x + p.y, 0.0))
  )) * sign(p.x - p.y);
}

float computeMask(vec2 uv) {
  if (uMaskShape == 0) return 1.0;
  float aspect = uCanvasSize.x / max(1.0, uCanvasSize.y);
  vec2 p = (uv - (vec2(0.5) + uMaskCenter * 0.5));
  p.x *= aspect;
  float c = cos(-uMaskRot);
  float s = sin(-uMaskRot);
  p = mat2(c, -s, s, c) * p;

  vec2 halfSize = max(vec2(0.02), uMaskSize * 0.5);
  float dist = 0.0;

  if (uMaskShape == 1) {
    // Circle / ellipse
    vec2 q = p / vec2(halfSize.x * aspect, halfSize.y);
    dist = length(q) - 1.0;
  } else if (uMaskShape == 2) {
    // Rectangle
    vec2 d = abs(p) - vec2(halfSize.x * aspect, halfSize.y);
    dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  } else if (uMaskShape == 3) {
    // Split screen
    dist = p.x;
  } else if (uMaskShape == 4) {
    // Filmstrip horizontal band
    dist = abs(p.y) - halfSize.y * 0.65;
  } else if (uMaskShape == 5) {
    // Heart SDF
    vec2 hp = p / max(0.05, min(halfSize.x, halfSize.y));
    dist = sdHeart(hp * 1.15);
  }

  float feather = max(0.002, uMaskFeather * 0.35);
  float alpha = 1.0 - smoothstep(-feather, feather, dist);
  return uMaskInvert == 1 ? (1.0 - alpha) : alpha;
}

vec3 applyBlend(vec3 bg, vec3 fg, int mode) {
  if (mode == 1) return 1.0 - (1.0 - bg) * (1.0 - fg); // screen
  if (mode == 2) return bg * fg;                        // multiply
  if (mode == 3) {                                      // overlay
    return mix(2.0 * bg * fg, 1.0 - 2.0 * (1.0 - bg) * (1.0 - fg), step(0.5, bg));
  }
  if (mode == 4) return max(bg, fg);                    // lighten
  if (mode == 5) return min(bg, fg);                    // darken
  return fg;                                            // normal
}

void main() {
  vec4 bg = texture(uBackdrop, vUv);

  // Transform canvas UV into clip local space (aspect-corrected contain)
  float canvasAspect = uCanvasSize.x / max(1.0, uCanvasSize.y);
  float srcAspect = uSourceSize.x / max(1.0, uSourceSize.y);

  vec2 centered = vUv - 0.5 - vec2(uTranslate.x * 0.5, -uTranslate.y * 0.5);
  centered.x *= canvasAspect;

  float c = cos(-uRotation);
  float s = sin(-uRotation);
  centered = mat2(c, -s, s, c) * centered;
  centered /= max(0.01, uScale);

  // Fit source inside canvas frame
  vec2 fitScale;
  if (srcAspect > canvasAspect) {
    fitScale = vec2(canvasAspect, canvasAspect / srcAspect);
  } else {
    fitScale = vec2(srcAspect, 1.0);
  }
  vec2 srcUv = centered / fitScale + 0.5;
  srcUv = vec2(
    uFlip.x < 0.0 ? 1.0 - srcUv.x : srcUv.x,
    uFlip.y < 0.0 ? 1.0 - srcUv.y : srcUv.y
  );

  if (srcUv.x < 0.0 || srcUv.x > 1.0 || srcUv.y < 0.0 || srcUv.y > 1.0) {
    outColor = bg;
    return;
  }

  // Flip Y when sampling HTML video/canvas textures uploaded right-side-up
  vec2 sampleUv = vec2(srcUv.x, 1.0 - srcUv.y);
  vec4 tex = texture(uSource, sampleUv);
  vec3 col = tex.rgb;
  float alpha = tex.a;

  // Unsharp mask sharpen
  if (uSharpen > 0.005) {
    vec2 px = 1.0 / max(vec2(1.0), uSourceSize);
    vec3 blur = (
      texture(uSource, sampleUv + vec2(px.x, 0.0)).rgb +
      texture(uSource, sampleUv - vec2(px.x, 0.0)).rgb +
      texture(uSource, sampleUv + vec2(0.0, px.y)).rgb +
      texture(uSource, sampleUv - vec2(0.0, px.y)).rgb
    ) * 0.25;
    col = clamp(col + (col - blur) * (uSharpen * 1.8), 0.0, 1.0);
  }

  // Color grading
  col *= pow(2.0, uExposure);
  col += vec3(uBrightness);
  col = (col - 0.5) * (1.0 + uContrast) + 0.5;
  col.r += uTemperature * 0.14;
  col.b -= uTemperature * 0.14;
  col.g += uTint * 0.12;
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, 1.0 + uSaturation);
  col = clamp(col, 0.0, 1.0);

  // Real WebGL2 Hardware 3D .cube LUT lookup
  if (uHasLut == 1 && uLutIntensity > 0.001) {
    float scale = (uLutSize - 1.0) / max(2.0, uLutSize);
    float offset = 0.5 / max(2.0, uLutSize);
    vec3 lutCol = texture(uLutTex, col * scale + offset).rgb;
    col = mix(col, lutCol, clamp(uLutIntensity, 0.0, 1.0));
  }

  // Vignette
  if (uVignette > 0.005) {
    float d = length((srcUv - 0.5) * vec2(1.3, 1.3));
    float vig = 1.0 - smoothstep(0.35, 1.05, d) * uVignette;
    col *= vig;
  }

  // Real GPU Chroma Key (YCbCr chroma distance + spill suppression)
  if (uChromaEnabled == 1) {
    vec2 keyCbCr = toCbCr(uChromaColor);
    vec2 pxCbCr = toCbCr(col);
    float dist = distance(pxCbCr, keyCbCr);
    float maskKey = smoothstep(uChromaSim, uChromaSim + max(0.005, uChromaSmooth), dist);
    alpha *= maskKey;

    if (uChromaSpill > 0.01) {
      float spillAmt = 1.0 - smoothstep(uChromaSim, uChromaSim + max(0.02, uChromaSmooth * 2.5), dist);
      float gray = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col, vec3(gray), spillAmt * uChromaSpill * 0.85);
    }
  }

  // Feathered geometric mask
  alpha *= computeMask(vUv);
  alpha *= clamp(uOpacity, 0.0, 1.0);

  vec3 blended = applyBlend(bg.rgb, col, uBlendMode);
  vec3 finalRgb = mix(bg.rgb, blended, alpha);
  float finalA = clamp(bg.a + alpha * (1.0 - bg.a), 0.0, 1.0);
  outColor = vec4(finalRgb, finalA);
}
`;

const EFFECT_FRAG_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBackdrop;
uniform vec2 uCanvasSize;
uniform int uEffectType;
uniform float uIntensity;
uniform float uTime;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec4 base = texture(uBackdrop, vUv);
  float amt = clamp(uIntensity, 0.0, 2.0);
  vec2 px = 1.0 / max(vec2(1.0), uCanvasSize);

  if (uEffectType == 1) {
    // RGB Glitch / Chromatic Aberration
    vec2 dir = (vUv - 0.5) * 0.016 * amt;
    float jitter = (hash12(vec2(floor(vUv.y * 90.0), floor(uTime * 24.0))) - 0.5) * 0.014 * amt;
    float r = texture(uBackdrop, clamp(vUv + dir + vec2(jitter, 0.0), 0.0, 1.0)).r;
    float g = texture(uBackdrop, clamp(vUv, 0.0, 1.0)).g;
    float b = texture(uBackdrop, clamp(vUv - dir - vec2(jitter, 0.0), 0.0, 1.0)).b;
    outColor = vec4(r, g, b, base.a);
    return;
  }

  if (uEffectType == 2) {
    // VHS Retro
    float wobble = sin(vUv.y * 40.0 + uTime * 8.0) * 0.0025 * amt;
    vec2 uv = clamp(vUv + vec2(wobble, 0.0), 0.0, 1.0);
    float r = texture(uBackdrop, clamp(uv + vec2(0.004 * amt, 0.0), 0.0, 1.0)).r;
    float g = texture(uBackdrop, uv).g;
    float b = texture(uBackdrop, clamp(uv - vec2(0.004 * amt, 0.0), 0.0, 1.0)).b;
    float scan = 1.0 - (0.14 * amt) * (0.5 + 0.5 * sin(vUv.y * uCanvasSize.y * 1.4));
    float noise = (hash12(vUv * 500.0 + uTime * 31.0) - 0.5) * 0.09 * amt;
    outColor = vec4(clamp(vec3(r, g, b) * scan + noise, 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 3) {
    // Cinema Bloom
    vec3 glow = vec3(0.0);
    float total = 0.0;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        vec2 off = vec2(float(x), float(y)) * px * 5.0;
        vec3 s = texture(uBackdrop, clamp(vUv + off, 0.0, 1.0)).rgb;
        float b = max(0.0, dot(s, vec3(0.2126, 0.7152, 0.0722)) - 0.52);
        glow += s * b;
        total += 1.0;
      }
    }
    glow /= max(1.0, total);
    outColor = vec4(clamp(base.rgb + glow * amt * 1.65, 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 4) {
    // Gaussian Blur
    vec3 sum = vec3(0.0);
    float wSum = 0.0;
    float radius = 4.5 * amt;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        float w = exp(-float(x * x + y * y) / 4.5);
        vec2 off = vec2(float(x), float(y)) * px * radius;
        sum += texture(uBackdrop, clamp(vUv + off, 0.0, 1.0)).rgb * w;
        wSum += w;
      }
    }
    outColor = vec4(sum / wSum, base.a);
    return;
  }

  if (uEffectType == 5) {
    // Vignette
    float d = length((vUv - 0.5) * 1.45);
    float vig = 1.0 - smoothstep(0.3, 1.05, d) * min(1.0, amt * 0.85);
    outColor = vec4(base.rgb * vig, base.a);
    return;
  }

  if (uEffectType == 6) {
    // Animated Film Grain
    float n = (hash12(vUv * uCanvasSize + vec2(uTime * 123.4, uTime * 71.1)) - 0.5) * 0.16 * amt;
    outColor = vec4(clamp(base.rgb + vec3(n), 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 7) {
    // Neon Sobel Edge Glow
    float tl = dot(texture(uBackdrop, vUv + px * vec2(-1.0,  1.0)).rgb, vec3(0.333));
    float tc = dot(texture(uBackdrop, vUv + px * vec2( 0.0,  1.0)).rgb, vec3(0.333));
    float tr = dot(texture(uBackdrop, vUv + px * vec2( 1.0,  1.0)).rgb, vec3(0.333));
    float ml = dot(texture(uBackdrop, vUv + px * vec2(-1.0,  0.0)).rgb, vec3(0.333));
    float mr = dot(texture(uBackdrop, vUv + px * vec2( 1.0,  0.0)).rgb, vec3(0.333));
    float bl = dot(texture(uBackdrop, vUv + px * vec2(-1.0, -1.0)).rgb, vec3(0.333));
    float bc = dot(texture(uBackdrop, vUv + px * vec2( 0.0, -1.0)).rgb, vec3(0.333));
    float br = dot(texture(uBackdrop, vUv + px * vec2( 1.0, -1.0)).rgb, vec3(0.333));
    float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    float edge = clamp(sqrt(gx * gx + gy * gy) * 2.2 * amt, 0.0, 1.0);
    vec3 neon = vec3(0.0, 0.9, 1.0) * edge;
    outColor = vec4(clamp(base.rgb * (1.0 - 0.45 * amt) + neon, 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 8) {
    // Radial Motion Blur / Speed Zoom
    vec2 dir = (vUv - 0.5) * 0.045 * amt;
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int i = 0; i < 12; i++) {
      float t = float(i) / 11.0;
      float w = 1.0 - t * 0.55;
      acc += texture(uBackdrop, clamp(vUv - dir * t, 0.0, 1.0)).rgb * w;
      wSum += w;
    }
    outColor = vec4(acc / wSum, base.a);
    return;
  }

  if (uEffectType == 9) {
    // Fisheye / Barrel Lens Warp
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float power = 0.45 * amt;
    float bind = r > 0.0001 ? atan(r * (1.0 + power * 2.0)) / (r * atan(1.0 + power * 2.0)) : 1.0;
    vec2 uv = clamp(p * bind * 0.5 + 0.5, 0.0, 1.0);
    outColor = vec4(texture(uBackdrop, uv).rgb, base.a);
    return;
  }

  if (uEffectType == 10) {
    // Clean Radial Chromatic Aberration
    vec2 d = (vUv - 0.5);
    float dist = dot(d, d);
    vec2 off = d * dist * 0.045 * amt;
    float r = texture(uBackdrop, clamp(vUv + off, 0.0, 1.0)).r;
    float g = base.g;
    float b = texture(uBackdrop, clamp(vUv - off, 0.0, 1.0)).b;
    outColor = vec4(r, g, b, base.a);
    return;
  }

  if (uEffectType == 11) {
    // Prism / Kaleidoscope Split
    vec2 p = vUv - 0.5;
    float angle = atan(p.y, p.x);
    float radius = length(p);
    float seg = 6.2831853 / max(3.0, floor(4.0 + amt * 4.0));
    angle = mod(angle, seg);
    angle = abs(angle - seg * 0.5);
    vec2 kuv = clamp(vec2(cos(angle), sin(angle)) * radius + 0.5, 0.0, 1.0);
    vec3 kcol = texture(uBackdrop, kuv).rgb;
    outColor = vec4(mix(base.rgb, kcol, min(1.0, amt)), base.a);
    return;
  }

  if (uEffectType == 12) {
    // CRT Curvature + RGB Phosphor Scanlines
    vec2 p = vUv * 2.0 - 1.0;
    p *= 1.0 + dot(p, p) * 0.08 * amt;
    vec2 uv = p * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      outColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    vec3 c = texture(uBackdrop, uv).rgb;
    float scan = 1.0 - (0.22 * amt) * (0.5 + 0.5 * sin(uv.y * uCanvasSize.y * 1.8));
    float mask = 1.0 - (0.12 * amt) * (0.5 + 0.5 * sin(uv.x * uCanvasSize.x * 1.5));
    outColor = vec4(c * scan * mask, base.a);
    return;
  }

  if (uEffectType == 13) {
    // Warm Film Halation + Anamorphic Streak
    vec3 halo = vec3(0.0);
    for (int i = -6; i <= 6; i++) {
      vec2 off = vec2(float(i) * px.x * 7.0, 0.0);
      vec3 s = texture(uBackdrop, clamp(vUv + off, 0.0, 1.0)).rgb;
      float hi = max(0.0, dot(s, vec3(0.2126, 0.7152, 0.0722)) - 0.65);
      halo += s * hi * vec3(1.0, 0.42, 0.18);
    }
    halo /= 13.0;
    outColor = vec4(clamp(base.rgb + halo * amt * 2.1, 0.0, 1.0), base.a);
    return;
  }

  outColor = base;
}
`;

const BLIT_FRAG_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
void main() {
  outColor = texture(uTex, vUv);
}
`;

interface PingPongBuffer {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
}

interface CachedLutTexture {
  tex: WebGLTexture;
  size: number;
}

/**
 * Unified WebGL2 GPU Compositor powering BOTH live 60fps Preview AND 1:1 MP4 Export.
 * Guarantees pixel-identical rendering between viewport and exported video.
 */
export class WebGLCompositor {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private width = 1280;
  private height = 720;

  private layerProg: WebGLProgram;
  private effectProg: WebGLProgram;
  private transitionProg: WebGLProgram;
  private blitProg: WebGLProgram;

  private pingA: PingPongBuffer;
  private pingB: PingPongBuffer;
  private transFromBuf: PingPongBuffer;
  private transToBuf: PingPongBuffer;
  private sourceTex: WebGLTexture;
  private textTex: WebGLTexture;
  private identityLutTex: WebGLTexture;

  private lutCache = new Map<string, CachedLutTexture>();
  private lutLoading = new Set<string>();
  private textCanvas: HTMLCanvasElement;
  private textCtx: CanvasRenderingContext2D;
  private onAssetLoaded?: () => void;

  constructor(canvas: HTMLCanvasElement, onAssetLoaded?: () => void) {
    this.canvas = canvas;
    this.onAssetLoaded = onAssetLoaded;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
    });
    if (!gl) {
      throw new Error("WebGL2 is required for Cadence GPU compositing");
    }
    this.gl = gl;

    this.layerProg = this.createProgram(VERTEX_SHADER, LAYER_FRAG_SHADER);
    this.effectProg = this.createProgram(VERTEX_SHADER, EFFECT_FRAG_SHADER);
    this.transitionProg = this.createProgram(VERTEX_SHADER, TRANSITION_FRAG_SHADER);
    this.blitProg = this.createProgram(VERTEX_SHADER, BLIT_FRAG_SHADER);

    this.sourceTex = this.createTexture2D();
    this.textTex = this.createTexture2D();
    this.identityLutTex = this.createIdentityLut3D();

    this.pingA = this.createPingPong(this.width, this.height);
    this.pingB = this.createPingPong(this.width, this.height);
    this.transFromBuf = this.createPingPong(this.width, this.height);
    this.transToBuf = this.createPingPong(this.width, this.height);

    this.textCanvas = document.createElement("canvas");
    this.textCanvas.width = this.width;
    this.textCanvas.height = this.height;
    const ctx = this.textCanvas.getContext("2d");
    if (!ctx) throw new Error("Canvas2D unavailable");
    this.textCtx = ctx;
  }

  public resize(width: number, height: number) {
    const w = Math.max(2, Math.floor(width / 2) * 2);
    const h = Math.max(2, Math.floor(height / 2) * 2);
    if (this.width === w && this.height === h && this.canvas.width === w && this.canvas.height === h) {
      return;
    }
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.textCanvas.width = w;
    this.textCanvas.height = h;

    this.destroyPingPong(this.pingA);
    this.destroyPingPong(this.pingB);
    this.destroyPingPong(this.transFromBuf);
    this.destroyPingPong(this.transToBuf);
    this.pingA = this.createPingPong(w, h);
    this.pingB = this.createPingPong(w, h);
    this.transFromBuf = this.createPingPong(w, h);
    this.transToBuf = this.createPingPong(w, h);
  }

  private createShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to allocate WebGL shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${log}`);
    }
    return shader;
  }

  private createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.createShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this.createShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error("Failed to create WebGL program");
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Program link error: ${log}`);
    }
    return prog;
  }

  private createTexture2D(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private createIdentityLut3D(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    const data = new Uint8Array([
      0, 0, 0, 255, 255, 0, 0, 255,
      0, 255, 0, 255, 255, 255, 0, 255,
      0, 0, 255, 255, 255, 0, 255, 255,
      0, 255, 255, 255, 255, 255, 255, 255,
    ]);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA, 2, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return tex;
  }

  private uploadLut3D(parsed: ParsedLut3D): CachedLutTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA,
      parsed.size,
      parsed.size,
      parsed.size,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      parsed.data,
    );
    return { tex, size: parsed.size };
  }

  public async preloadLutsForState(state: ProjectState): Promise<void> {
    const paths = new Set<string>();
    for (const clip of state.clips) {
      if (clip.color?.lut_path) paths.add(clip.color.lut_path);
    }
    for (const path of paths) {
      if (this.lutCache.has(path)) continue;
      if (path.startsWith("builtin:")) {
        const built = buildBuiltinLut(path);
        if (built) this.lutCache.set(path, this.uploadLut3D(built));
      } else {
        try {
          const text = await fetchCubeLutText(path);
          const parsed = parseCubeLut(text);
          this.lutCache.set(path, this.uploadLut3D(parsed));
        } catch {
          // Skip invalid LUT silently
        }
      }
    }
  }

  private resolveLut(lutPath?: string | null): CachedLutTexture | null {
    if (!lutPath) return null;
    const cached = this.lutCache.get(lutPath);
    if (cached) return cached;

    if (lutPath.startsWith("builtin:")) {
      const built = buildBuiltinLut(lutPath);
      if (built) {
        const entry = this.uploadLut3D(built);
        this.lutCache.set(lutPath, entry);
        return entry;
      }
      return null;
    }

    if (!this.lutLoading.has(lutPath)) {
      this.lutLoading.add(lutPath);
      fetchCubeLutText(lutPath)
        .then((text) => {
          const parsed = parseCubeLut(text);
          this.lutCache.set(lutPath, this.uploadLut3D(parsed));
          this.onAssetLoaded?.();
        })
        .catch(() => {})
        .finally(() => {
          this.lutLoading.delete(lutPath);
        });
    }
    return null;
  }

  private createPingPong(width: number, height: number): PingPongBuffer {
    const gl = this.gl;
    const tex = this.createTexture2D();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex };
  }

  private destroyPingPong(buf: PingPongBuffer) {
    this.gl.deleteFramebuffer(buf.fbo);
    this.gl.deleteTexture(buf.tex);
  }

  /**
   * Renders the full multi-track timeline at `timeSec` via WebGL2 GPU shaders.
   */
  public renderFrame(
    state: ProjectState,
    timeSec: number,
    mediaPool: MediaPool,
    options?: { forExport?: boolean },
  ) {
    const gl = this.gl;
    const forExport = options?.forExport ?? false;

    const [bgR, bgG, bgB] = hexToRgb01(state.settings.background_color || "#000000");

    // Clear pingA with project background color
    gl.viewport(0, 0, this.width, this.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingA.fbo);
    gl.clearColor(bgR, bgG, bgB, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let readBuf = this.pingA;
    let writeBuf = this.pingB;

    const swap = () => {
      const tmp = readBuf;
      readBuf = writeBuf;
      writeBuf = tmp;
    };

    const assetById = new Map(state.assets.map((a) => [a.id, a]));
    const trackIndex = new Map(state.tracks.map((t, idx) => [t.id, idx]));
    const trackById = new Map(state.tracks.map((t) => [t.id, t]));

    // 1. Visual media clips (Video tracks bottom, Overlay tracks on top)
    const incomingTransitionIds = getActiveTransitionIncomingIds(state, timeSec);
    const activeVisualClips = state.clips
      .filter((clip) => {
        if (clip.kind.type !== "media") return false;
        if (timeSec < clip.start_sec || timeSec > clip.start_sec + clip.duration_sec) return false;
        const tr = trackById.get(clip.track_id);
        if (!tr || !tr.visible || tr.kind === "audio") return false;
        const asset = assetById.get(clip.kind.asset_id);
        return Boolean(asset && asset.kind !== "audio");
      })
      .sort((a, b) => {
        const ta = trackById.get(a.track_id);
        const tb = trackById.get(b.track_id);
        const priA = ta?.kind === "video" ? 0 : 1;
        const priB = tb?.kind === "video" ? 0 : 1;
        if (priA !== priB) return priA - priB;
        return (trackIndex.get(a.track_id) ?? 0) - (trackIndex.get(b.track_id) ?? 0);
      });

    for (const clip of activeVisualClips) {
      if (clip.kind.type !== "media") continue;
      if (incomingTransitionIds.has(clip.id)) continue;

      const asset = assetById.get(clip.kind.asset_id);
      if (!asset) continue;
      const sourceEl = mediaPool.getVisualSource(clip, asset, forExport);
      if (!sourceEl) continue;

      const srcW =
        sourceEl instanceof HTMLVideoElement ? sourceEl.videoWidth : sourceEl.naturalWidth;
      const srcH =
        sourceEl instanceof HTMLVideoElement ? sourceEl.videoHeight : sourceEl.naturalHeight;
      if (srcW <= 0 || srcH <= 0) continue;

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceEl);

      const localSec = Math.max(0, timeSec - clip.start_sec);
      const tr = evaluateClipTransform(clip, localSec);
      const lut = this.resolveLut(clip.color?.lut_path);

      const activeTrans = resolveClipTransitionAtTime(state, clip, timeSec);
      if (!activeTrans) {
        this.drawLayerPass(readBuf.tex, writeBuf.fbo, this.sourceTex, srcW, srcH, tr, clip, lut);
        swap();
        continue;
      }

      // Render outgoing clip A into transFromBuf
      this.drawLayerPass(
        readBuf.tex,
        this.transFromBuf.fbo,
        this.sourceTex,
        srcW,
        srcH,
        tr,
        clip,
        lut,
      );

      // Render incoming clip B (if present & ready) into transToBuf, else transition to backdrop
      let toTex = readBuf.tex;
      const toClip = activeTrans.toClip;
      if (toClip && toClip.kind.type === "media") {
        const toAsset = assetById.get(toClip.kind.asset_id);
        const toEl = toAsset ? mediaPool.getVisualSource(toClip, toAsset, forExport) : null;
        if (toEl) {
          const toW = toEl instanceof HTMLVideoElement ? toEl.videoWidth : toEl.naturalWidth;
          const toH = toEl instanceof HTMLVideoElement ? toEl.videoHeight : toEl.naturalHeight;
          if (toW > 0 && toH > 0) {
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, toEl);
            const toLocal = Math.max(0, timeSec - toClip.start_sec);
            const toTr = evaluateClipTransform(toClip, toLocal);
            const toLut = this.resolveLut(toClip.color?.lut_path);
            this.drawLayerPass(
              readBuf.tex,
              this.transToBuf.fbo,
              this.sourceTex,
              toW,
              toH,
              toTr,
              toClip,
              toLut,
            );
            toTex = this.transToBuf.tex;
          }
        }
      }

      this.drawTransitionPass(
        this.transFromBuf.tex,
        toTex,
        writeBuf.fbo,
        transitionIdToInt(activeTrans.transitionId),
        activeTrans.progress,
      );
      swap();
    }

    // 2. Effect clips (GPU post-process shaders applied over the composite)
    const activeEffects = state.clips.filter((clip) => {
      if (clip.kind.type !== "effect") return false;
      if (timeSec < clip.start_sec || timeSec > clip.start_sec + clip.duration_sec) return false;
      const tr = trackById.get(clip.track_id);
      return !tr || tr.visible;
    });

    for (const eff of activeEffects) {
      if (eff.kind.type !== "effect") continue;
      const effInt = effectIdToInt(eff.kind.effect_id);
      if (effInt === 0) continue;
      this.drawEffectPass(readBuf.tex, writeBuf.fbo, effInt, eff.kind.intensity, timeSec);
      swap();
    }

    // 3. Text clips rendered crisp on Canvas2D -> uploaded to WebGL2 overlay pass
    const activeTexts = state.clips.filter((clip) => {
      if (clip.kind.type !== "text") return false;
      if (timeSec < clip.start_sec || timeSec > clip.start_sec + clip.duration_sec) return false;
      const tr = trackById.get(clip.track_id);
      return !tr || tr.visible;
    });

    if (activeTexts.length > 0) {
      this.renderTextLayerToCanvas(activeTexts, timeSec);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.textTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.textCanvas);

      const identityClip: Clip = {
        id: "_text_layer",
        track_id: "",
        name: "",
        start_sec: 0,
        duration_sec: 1,
        kind: { type: "effect", effect_id: "", intensity: 1, params: {} },
        transform: {
          x: 0,
          y: 0,
          scale: 1,
          rotation_deg: 0,
          flip_h: false,
          flip_v: false,
          opacity: 1,
          blend_mode: "normal",
        },
        color: {
          brightness: 0,
          contrast: 0,
          saturation: 0,
          exposure: 0,
          temperature: 0,
          tint: 0,
          vignette: 0,
          sharpen: 0,
          lut_path: null,
          lut_intensity: 0,
        },
        chroma_key: {
          enabled: false,
          key_color: "#00FF00",
          similarity: 0.3,
          smoothness: 0.08,
          spill_suppression: 0,
        },
        mask: {
          shape: "none",
          center_x: 0,
          center_y: 0,
          width: 1,
          height: 1,
          rotation_deg: 0,
          feather: 0,
          invert: false,
        },
        keyframes: [],
      };
      this.drawLayerPass(
        readBuf.tex,
        writeBuf.fbo,
        this.textTex,
        this.width,
        this.height,
        identityClip.transform,
        identityClip,
        null,
      );
      swap();
    }

    // 4. Blit final composite to screen canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.blitProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, readBuf.tex);
    gl.uniform1i(gl.getUniformLocation(this.blitProg, "uTex"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawLayerPass(
    backdropTex: WebGLTexture,
    targetFbo: WebGLFramebuffer,
    sourceTex: WebGLTexture,
    srcW: number,
    srcH: number,
    tr: EvaluatedTransform,
    clip: Clip,
    lut: CachedLutTexture | null,
  ) {
    const gl = this.gl;
    const p = this.layerProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, backdropTex);
    gl.uniform1i(gl.getUniformLocation(p, "uBackdrop"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.uniform1i(gl.getUniformLocation(p, "uSource"), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, lut ? lut.tex : this.identityLutTex);
    gl.uniform1i(gl.getUniformLocation(p, "uLutTex"), 2);

    gl.uniform2f(gl.getUniformLocation(p, "uCanvasSize"), this.width, this.height);
    gl.uniform2f(gl.getUniformLocation(p, "uSourceSize"), srcW, srcH);
    gl.uniform2f(gl.getUniformLocation(p, "uTranslate"), tr.x, tr.y);
    gl.uniform1f(gl.getUniformLocation(p, "uScale"), tr.scale);
    gl.uniform1f(gl.getUniformLocation(p, "uRotation"), (tr.rotation_deg * Math.PI) / 180);
    gl.uniform2f(gl.getUniformLocation(p, "uFlip"), tr.flip_h ? -1 : 1, tr.flip_v ? -1 : 1);
    gl.uniform1f(gl.getUniformLocation(p, "uOpacity"), tr.opacity);
    gl.uniform1i(gl.getUniformLocation(p, "uBlendMode"), blendModeToInt(tr.blend_mode));

    const c = clip.color;
    gl.uniform1f(gl.getUniformLocation(p, "uExposure"), c?.exposure ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uBrightness"), c?.brightness ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uContrast"), c?.contrast ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uSaturation"), c?.saturation ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uTemperature"), c?.temperature ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uTint"), c?.tint ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uVignette"), c?.vignette ?? 0);
    gl.uniform1f(gl.getUniformLocation(p, "uSharpen"), c?.sharpen ?? 0);

    gl.uniform1i(gl.getUniformLocation(p, "uHasLut"), lut ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(p, "uLutSize"), lut ? lut.size : 2);
    gl.uniform1f(gl.getUniformLocation(p, "uLutIntensity"), c?.lut_intensity ?? 1);

    const ck = clip.chroma_key;
    const [kr, kg, kb] = hexToRgb01(ck?.key_color ?? "#00FF00");
    gl.uniform1i(gl.getUniformLocation(p, "uChromaEnabled"), ck?.enabled ? 1 : 0);
    gl.uniform3f(gl.getUniformLocation(p, "uChromaColor"), kr, kg, kb);
    gl.uniform1f(gl.getUniformLocation(p, "uChromaSim"), ck?.similarity ?? 0.32);
    gl.uniform1f(gl.getUniformLocation(p, "uChromaSmooth"), ck?.smoothness ?? 0.08);
    gl.uniform1f(gl.getUniformLocation(p, "uChromaSpill"), ck?.spill_suppression ?? 0.5);

    const m = clip.mask;
    gl.uniform1i(gl.getUniformLocation(p, "uMaskShape"), maskShapeToInt(m?.shape ?? "none"));
    gl.uniform2f(gl.getUniformLocation(p, "uMaskCenter"), m?.center_x ?? 0, m?.center_y ?? 0);
    gl.uniform2f(gl.getUniformLocation(p, "uMaskSize"), m?.width ?? 0.7, m?.height ?? 0.7);
    gl.uniform1f(gl.getUniformLocation(p, "uMaskRot"), ((m?.rotation_deg ?? 0) * Math.PI) / 180);
    gl.uniform1f(gl.getUniformLocation(p, "uMaskFeather"), m?.feather ?? 0);
    gl.uniform1i(gl.getUniformLocation(p, "uMaskInvert"), m?.invert ? 1 : 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawEffectPass(
    backdropTex: WebGLTexture,
    targetFbo: WebGLFramebuffer,
    effectType: number,
    intensity: number,
    timeSec: number,
  ) {
    const gl = this.gl;
    const p = this.effectProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, backdropTex);
    gl.uniform1i(gl.getUniformLocation(p, "uBackdrop"), 0);
    gl.uniform2f(gl.getUniformLocation(p, "uCanvasSize"), this.width, this.height);
    gl.uniform1i(gl.getUniformLocation(p, "uEffectType"), effectType);
    gl.uniform1f(gl.getUniformLocation(p, "uIntensity"), intensity);
    gl.uniform1f(gl.getUniformLocation(p, "uTime"), timeSec);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawTransitionPass(
    fromTex: WebGLTexture,
    toTex: WebGLTexture,
    targetFbo: WebGLFramebuffer,
    transitionType: number,
    progress: number,
  ) {
    const gl = this.gl;
    const p = this.transitionProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fromTex);
    gl.uniform1i(gl.getUniformLocation(p, "uFrom"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, toTex);
    gl.uniform1i(gl.getUniformLocation(p, "uTo"), 1);

    gl.uniform1f(gl.getUniformLocation(p, "uProgress"), progress);
    gl.uniform1i(gl.getUniformLocation(p, "uTransitionType"), transitionType);
    gl.uniform2f(gl.getUniformLocation(p, "uCanvasSize"), this.width, this.height);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private renderTextLayerToCanvas(textClips: Clip[], timeSec: number) {
    const ctx = this.textCtx;
    ctx.clearRect(0, 0, this.width, this.height);
    const scaleRatio = this.height / 1080;

    for (const clip of textClips) {
      if (clip.kind.type !== "text") continue;
      const tk = clip.kind;
      const local = Math.max(0, timeSec - clip.start_sec);
      const tr = evaluateClipTransform(clip, local);
      const anim = tk.animation || "none";

      let content = tk.content || "";
      let animAlpha = 1;
      let animScale = 1;
      let animOffsetY = 0;

      if (anim === "fade") {
        animAlpha = Math.min(1, local / 0.35);
      } else if (anim === "pop") {
        const p = Math.min(1, local / 0.28);
        animScale = 0.6 + 0.4 * (1 + Math.sin(p * Math.PI * 0.65) * 0.14 * (1 - p));
        animAlpha = Math.min(1, local / 0.12);
      } else if (anim === "slide_up") {
        const p = 1 - Math.pow(1 - Math.min(1, local / 0.35), 3);
        animOffsetY = (1 - p) * 60 * scaleRatio;
        animAlpha = Math.min(1, local / 0.25);
      } else if (anim === "typewriter") {
        const revealDur = Math.max(0.2, Math.min(clip.duration_sec * 0.75, content.length * 0.055));
        const chars = Math.max(1, Math.floor((Math.min(1, local / revealDur)) * content.length));
        content = content.slice(0, chars);
      } else if (anim === "cinematic_tracking") {
        const p = Math.min(1, local / Math.max(0.4, clip.duration_sec * 0.8));
        animAlpha = Math.min(1, local / 0.45);
        animScale = 0.94 + p * 0.08;
      }

      const fontSizePx = Math.max(12, (tk.font_size || 54) * scaleRatio);
      const cx = this.width * (0.5 + tr.x * 0.5);
      const cy = this.height * (0.5 + tr.y * 0.5) + animOffsetY;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, tr.opacity * animAlpha));
      ctx.translate(cx, cy);
      ctx.rotate((tr.rotation_deg * Math.PI) / 180);
      ctx.scale(
        (tr.flip_h ? -1 : 1) * tr.scale * animScale,
        (tr.flip_v ? -1 : 1) * tr.scale * animScale,
      );

      ctx.font = `700 ${fontSizePx}px "${tk.font_family || "Inter"}", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const lines = content.split("\n");
      const lineHeight = fontSizePx * 1.24;
      const totalH = lines.length * lineHeight;
      const trackingExtra =
        anim === "cinematic_tracking"
          ? Math.min(1, local / Math.max(0.4, clip.duration_sec * 0.8)) * fontSizePx * 0.28
          : 0;
      const maxW = Math.max(
        ...lines.map((l) => ctx.measureText(l).width + Math.max(0, l.length - 1) * trackingExtra),
        40,
      );

      if (tk.bg_color) {
        const padX = fontSizePx * 0.42;
        const padY = fontSizePx * 0.24;
        const bx = -maxW / 2 - padX;
        const by = -totalH / 2 - padY;
        const bw = maxW + padX * 2;
        const bh = totalH + padY * 2;
        const r = Math.min(18 * scaleRatio, bh * 0.35);
        ctx.fillStyle = tk.bg_color;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, r);
        ctx.fill();
      }

      const drawStyledGlyph = (text: string, x: number, y: number, fill: string) => {
        if (tk.stroke_width && tk.stroke_width > 0.2) {
          ctx.lineWidth = tk.stroke_width * 2 * scaleRatio;
          ctx.strokeStyle = tk.stroke_color || "#000000";
          ctx.lineJoin = "round";
          ctx.strokeText(text, x, y);
        }
        ctx.fillStyle = fill;
        ctx.fillText(text, x, y);
      };

      if (anim === "wave" || anim === "cinematic_tracking") {
        lines.forEach((line, idx) => {
          const ly = -totalH / 2 + lineHeight * (idx + 0.5);
          const chars = Array.from(line);
          const widths = chars.map((ch) => ctx.measureText(ch).width);
          const totalLineW =
            widths.reduce((a, b) => a + b, 0) + Math.max(0, chars.length - 1) * trackingExtra;
          let cursorX = -totalLineW / 2;
          chars.forEach((ch, ci) => {
            const cw = widths[ci];
            const waveY =
              anim === "wave" ? Math.sin(local * 6.5 + ci * 0.55) * fontSizePx * 0.14 : 0;
            drawStyledGlyph(ch, cursorX + cw / 2, ly + waveY, tk.color || "#FFFFFF");
            cursorX += cw + trackingExtra;
          });
        });
      } else if (anim === "word_bounce" || anim === "karaoke_highlight") {
        const allWords = content.split(/\s+/).filter(Boolean);
        let globalWordIdx = 0;
        const progress = Math.max(0, Math.min(1, local / Math.max(0.2, clip.duration_sec)));
        const activeWordIdx = Math.floor(progress * Math.max(1, allWords.length));

        lines.forEach((line, idx) => {
          const ly = -totalH / 2 + lineHeight * (idx + 0.5);
          const words = line.split(" ");
          const spaceW = ctx.measureText(" ").width;
          const wordWidths = words.map((w) => ctx.measureText(w).width);
          const lineW =
            wordWidths.reduce((a, b) => a + b, 0) + Math.max(0, words.length - 1) * spaceW;
          let cursorX = -lineW / 2;

          words.forEach((w, wi) => {
            const ww = wordWidths[wi];
            const wx = cursorX + ww / 2;
            if (anim === "word_bounce") {
              const delay = globalWordIdx * 0.11;
              const wp = Math.max(0, Math.min(1, (local - delay) / 0.24));
              if (wp > 0.01) {
                const ws = 0.5 + 0.5 * (1 + Math.sin(wp * Math.PI * 0.75) * 0.18 * (1 - wp));
                ctx.save();
                ctx.translate(wx, ly);
                ctx.scale(ws, ws);
                ctx.globalAlpha *= Math.min(1, wp * 2);
                drawStyledGlyph(w, 0, 0, tk.color || "#FFFFFF");
                ctx.restore();
              }
            } else {
              const isHighlighted = globalWordIdx <= activeWordIdx;
              const fill = isHighlighted ? "#00E5FF" : tk.color || "#FFFFFF";
              drawStyledGlyph(w, wx, ly, fill);
            }
            cursorX += ww + spaceW;
            globalWordIdx++;
          });
        });
      } else if (anim === "glitch_text") {
        const jitterX = Math.sin(local * 47.0) * 4.5 * scaleRatio;
        const jitterY = Math.cos(local * 31.0) * 2.0 * scaleRatio;
        lines.forEach((line, idx) => {
          const ly = -totalH / 2 + lineHeight * (idx + 0.5);
          ctx.save();
          ctx.globalAlpha *= 0.72;
          ctx.fillStyle = "#FF2A55";
          ctx.fillText(line, -jitterX - 2.5 * scaleRatio, ly + jitterY);
          ctx.fillStyle = "#00E5FF";
          ctx.fillText(line, jitterX + 2.5 * scaleRatio, ly - jitterY);
          ctx.restore();
          drawStyledGlyph(line, 0, ly, tk.color || "#FFFFFF");
        });
      } else {
        lines.forEach((line, idx) => {
          const ly = -totalH / 2 + lineHeight * (idx + 0.5);
          drawStyledGlyph(line, 0, ly, tk.color || "#FFFFFF");
        });
      }

      ctx.restore();
    }
  }

  /**
   * Reads raw bottom-to-top RGBA bytes directly from the WebGL2 framebuffer.
   * Rust's `ExportManager` applies `vflip,format=yuv420p` in FFmpeg with zero JS flip cost.
   */
  public readRgbaFrame(): Uint8Array {
    const out = new Uint8Array(this.width * this.height * 4);
    this.gl.readPixels(0, 0, this.width, this.height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, out);
    return out;
  }

  public dispose() {
    const gl = this.gl;
    this.destroyPingPong(this.pingA);
    this.destroyPingPong(this.pingB);
    this.destroyPingPong(this.transFromBuf);
    this.destroyPingPong(this.transToBuf);
    gl.deleteTexture(this.sourceTex);
    gl.deleteTexture(this.textTex);
    gl.deleteTexture(this.identityLutTex);
    for (const entry of this.lutCache.values()) {
      gl.deleteTexture(entry.tex);
    }
    this.lutCache.clear();
    gl.deleteProgram(this.layerProg);
    gl.deleteProgram(this.effectProg);
    gl.deleteProgram(this.transitionProg);
    gl.deleteProgram(this.blitProg);
  }
}
