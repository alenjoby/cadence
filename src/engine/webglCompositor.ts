import { fetchCubeLutText } from "../api";
import type { AdjustmentMask, Clip, ProjectState, Transform } from "../types";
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
    case "camera_shake":
      return 14;
    case "letterbox":
      return 15;
    case "anamorphic_flare":
      return 16;
    case "light_leaks":
      return 17;
    case "orton_glow":
      return 18;
    case "tilt_shift":
      return 19;
    case "film_weave":
      return 20;
    case "motion_blur":
      return 21;
    case "color_isolation":
      return 22;
    case "duotone":
      return 23;
    case "thermal":
      return 24;
    case "halftone":
      return 25;
    case "underwater":
      return 26;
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
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uTemperature;
uniform float uTint;
uniform float uVibrance;
uniform float uClarity;
uniform float uDehaze;
uniform float uVignette;
uniform float uSharpen;
uniform float uFade;

// 3D LUT
uniform int uHasLut;
uniform float uLutSize;
uniform float uLutIntensity;

// 8-Channel Lightroom HSL Color Mixer
uniform int uHasHsl;
uniform vec3 uHsl[8]; // (hue, sat, lum) for Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta

// DaVinci 3-Way Color Wheels & 5-Point Luma Spline Curve
uniform int uHasWheels;
uniform vec3 uLift;
uniform vec3 uGamma;
uniform vec3 uGain;
uniform int uHasCurve;
uniform float uCurve[5];

// FBO source orientation + Keyframe Transform Motion Blur
uniform int uSourceIsFbo;
uniform vec3 uMotionBlur; // (velX, velY, velScale)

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

vec3 rgbToHsl(vec3 c) {
  float maxC = max(c.r, max(c.g, c.b));
  float minC = min(c.r, min(c.g, c.b));
  float l = 0.5 * (maxC + minC);
  float d = maxC - minC;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / max(1e-5, 2.0 - maxC - minC) : d / max(1e-5, maxC + minC);
  float h = 0.0;
  if (maxC == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
  else if (maxC == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, s, l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hslToRgb(vec3 hsl) {
  if (hsl.y < 1e-5) return vec3(hsl.z);
  float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
  float p = 2.0 * hsl.z - q;
  return vec3(
    hue2rgb(p, q, hsl.x + 1.0 / 3.0),
    hue2rgb(p, q, hsl.x),
    hue2rgb(p, q, hsl.x - 1.0 / 3.0)
  );
}

vec3 applyHslMixer(vec3 rgb) {
  vec3 hsl = rgbToHsl(rgb);
  if (hsl.y < 0.02) return rgb;
  float deg = hsl.x * 360.0;
  const float centers[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 225.0, 275.0, 320.0);
  const float widths[8]  = float[8](32.0, 28.0, 38.0, 58.0, 48.0, 46.0, 46.0, 42.0);
  float dH = 0.0;
  float dS = 0.0;
  float dL = 0.0;
  for (int i = 0; i < 8; i++) {
    float dist = abs(deg - centers[i]);
    dist = min(dist, 360.0 - dist);
    float w = smoothstep(widths[i], 0.0, dist);
    dH += uHsl[i].x * w;
    dS += uHsl[i].y * w;
    dL += uHsl[i].z * w;
  }
  float satGuard = smoothstep(0.02, 0.14, hsl.y);
  hsl.x = fract(hsl.x + dH * 0.085 * satGuard);
  hsl.y = clamp(hsl.y * (1.0 + dS * 0.85), 0.0, 1.0);
  hsl.z = clamp(hsl.z + dL * 0.24 * satGuard * (1.0 - abs(2.0 * hsl.z - 1.0) * 0.45), 0.0, 1.0);
  return hslToRgb(hsl);
}

float evalLumaCurve(float x) {
  float cx = clamp(x, 0.0, 1.0) * 4.0;
  int seg = min(3, int(floor(cx)));
  float t = cx - float(seg);
  float p0 = uCurve[max(0, seg - 1)];
  float p1 = uCurve[seg];
  float p2 = uCurve[min(4, seg + 1)];
  float p3 = uCurve[min(4, seg + 2)];
  float t2 = t * t;
  float t3 = t2 * t;
  // Catmull-Rom cubic spline clamped to prevent ringing
  float y = 0.5 * (
    (2.0 * p1) +
    (-p0 + p2) * t +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
  );
  return clamp(y, 0.0, 1.0);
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

  // Flip Y when sampling HTML video/canvas textures uploaded right-side-up (skip for FBO Adjustment Layers)
  vec2 sampleUv = uSourceIsFbo == 1 ? srcUv : vec2(srcUv.x, 1.0 - srcUv.y);
  vec4 tex = texture(uSource, sampleUv);
  if (dot(abs(uMotionBlur), vec3(1.0)) > 0.0008) {
    vec4 acc = vec4(0.0);
    vec2 radial = sampleUv - 0.5;
    for (int i = -3; i <= 3; i++) {
      float sh = float(i) / 6.0;
      vec2 mUv = clamp(
        sampleUv + vec2(-uMotionBlur.x, uMotionBlur.y) * sh - radial * uMotionBlur.z * sh,
        0.001,
        0.999
      );
      acc += texture(uSource, mUv);
    }
    tex = acc / 7.0;
  }
  vec3 col = tex.rgb;
  float alpha = tex.a;

  // Unsharp mask sharpen + Lightroom Clarity micro-contrast
  if (uSharpen > 0.005 || abs(uClarity) > 0.005) {
    vec2 px = 1.0 / max(vec2(1.0), uSourceSize);
    vec2 cOff = px * (abs(uClarity) > 0.005 ? 2.5 : 1.0);
    vec3 blur = (
      texture(uSource, sampleUv + vec2(cOff.x, 0.0)).rgb +
      texture(uSource, sampleUv - vec2(cOff.x, 0.0)).rgb +
      texture(uSource, sampleUv + vec2(0.0, cOff.y)).rgb +
      texture(uSource, sampleUv - vec2(0.0, cOff.y)).rgb
    ) * 0.25;
    if (uSharpen > 0.005) {
      col = clamp(col + (col - blur) * (uSharpen * 1.8), 0.0, 1.0);
    }
    if (abs(uClarity) > 0.005) {
      float lumC = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float midMask = clamp(4.0 * lumC * (1.0 - lumC), 0.15, 1.0);
      col = clamp(col + (col - blur) * (uClarity * 0.85 * midMask), 0.0, 1.0);
    }
  }

  // Lightroom Tone + Color + Presence Grading
  col *= pow(2.0, uExposure);
  col += vec3(uBrightness);

  // Highlights / Shadows / Whites / Blacks tone zones
  float baseLuma = dot(clamp(col, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
  float hiMask = smoothstep(0.45, 0.92, baseLuma);
  float shMask = 1.0 - smoothstep(0.08, 0.55, baseLuma);
  float whMask = smoothstep(0.68, 1.0, baseLuma);
  float blMask = 1.0 - smoothstep(0.0, 0.32, baseLuma);
  col += vec3(uHighlights * 0.35 * hiMask);
  col += vec3(uShadows * 0.35 * shMask);
  col += vec3(uWhites * 0.28 * whMask);
  col += vec3(uBlacks * 0.28 * blMask);

  // Dehaze: removes atmospheric veil & enriches local depth
  if (abs(uDehaze) > 0.005) {
    float dh = uDehaze * 0.38;
    col = clamp((col - 0.12 * dh) / max(0.25, 1.0 - 0.22 * dh), 0.0, 1.5);
  }

  col = (col - 0.5) * (1.0 + uContrast) + 0.5;
  col.r += uTemperature * 0.14;
  col.b -= uTemperature * 0.14;
  col.g += uTint * 0.12;

  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  if (abs(uVibrance) > 0.005) {
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float satEst = maxC - minC;
    float vibWeight = (1.0 - satEst) * uVibrance;
    col = mix(vec3(luma), col, max(0.0, 1.0 + vibWeight));
  }
  col = mix(vec3(luma), col, max(0.0, 1.0 + uSaturation + max(0.0, uDehaze) * 0.18));

  // Film Fade (lifts black floor gently)
  if (uFade > 0.005) {
    float f = clamp(uFade, 0.0, 1.0);
    col = col * (1.0 - 0.14 * f) + vec3(0.11 * f);
  }
  col = clamp(col, 0.0, 1.0);

  // DaVinci 3-Way Color Wheels (Lift / Gamma / Gain)
  if (uHasWheels == 1) {
    col = col * max(vec3(0.05), vec3(1.0) + uGain);
    col = col + uLift * (vec3(1.0) - clamp(col, 0.0, 1.0)) * 0.65;
    col = pow(max(col, vec3(0.0)), vec3(1.0) / max(vec3(0.18), vec3(1.0) + uGamma));
  }

  // 5-Point Luma Spline Tone Curve (chroma-preserving)
  if (uHasCurve == 1) {
    vec3 clamped = clamp(col, 0.0, 1.0);
    float oldL = dot(clamped, vec3(0.2126, 0.7152, 0.0722));
    float newL = evalLumaCurve(oldL);
    vec3 ratioScaled = clamped * (newL / max(0.004, oldL));
    vec3 offsetScaled = clamped + vec3(newL - oldL);
    col = clamp(mix(offsetScaled, ratioScaled, smoothstep(0.0, 0.08, oldL)), 0.0, 1.0);
  }

  // 8-Channel Lightroom HSL Color Mixer
  if (uHasHsl == 1) {
    col = clamp(applyHslMixer(col), 0.0, 1.0);
  }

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

  if (uEffectType == 14) {
    // Handheld Camera Shake
    float sx = (sin(uTime * 19.3) * 0.6 + sin(uTime * 37.1) * 0.4) * 0.012 * amt;
    float sy = (cos(uTime * 14.7) * 0.6 + cos(uTime * 29.5) * 0.4) * 0.012 * amt;
    float rot = sin(uTime * 11.2) * 0.018 * amt;
    float zoom = 1.0 + 0.05 * min(1.5, amt);
    vec2 p = (vUv - 0.5) / zoom;
    float cr = cos(rot);
    float sr = sin(rot);
    vec2 suv = clamp(mat2(cr, -sr, sr, cr) * p + 0.5 + vec2(sx, sy), 0.0, 1.0);
    outColor = texture(uBackdrop, suv);
    return;
  }

  if (uEffectType == 15) {
    // Cinema 2.39:1 Letterbox Matte
    float bar = 0.125 * clamp(amt, 0.0, 1.8);
    if (vUv.y < bar || vUv.y > 1.0 - bar) {
      outColor = vec4(0.0, 0.0, 0.0, 1.0);
    } else {
      outColor = base;
    }
    return;
  }

  if (uEffectType == 16) {
    // Anamorphic Blue Lens Flare Streak
    vec3 flare = vec3(0.0);
    for (int i = -10; i <= 10; i++) {
      vec2 off = vec2(float(i) * px.x * 16.0, 0.0);
      vec3 s = texture(uBackdrop, clamp(vUv + off, 0.0, 1.0)).rgb;
      float hi = max(0.0, dot(s, vec3(0.2126, 0.7152, 0.0722)) - 0.72);
      float fall = 1.0 - abs(float(i)) / 11.0;
      flare += vec3(0.18, 0.55, 1.0) * hi * fall;
    }
    flare /= 7.5;
    outColor = vec4(clamp(base.rgb + flare * amt * 1.4, 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 17) {
    // Organic Warm Amber + Magenta Light Leaks
    float p1 = sin(vUv.x * 3.1 + uTime * 0.9) * cos(vUv.y * 2.4 - uTime * 0.7);
    float mask1 = smoothstep(0.05, 0.95, 1.0 - length(vUv - vec2(0.15 + 0.1 * sin(uTime * 0.8), 0.85)));
    float mask2 = smoothstep(0.1, 0.9, 1.0 - length(vUv - vec2(0.88, 0.25 + 0.12 * cos(uTime * 0.6))));
    vec3 leak = vec3(1.0, 0.46, 0.12) * mask1 * (0.55 + 0.45 * p1) + vec3(0.95, 0.18, 0.52) * mask2 * 0.65;
    vec3 screened = 1.0 - (1.0 - base.rgb) * (1.0 - clamp(leak * amt * 0.85, 0.0, 1.0));
    outColor = vec4(screened, base.a);
    return;
  }

  if (uEffectType == 18) {
    // Orton Dreamy Soft Glow
    vec3 blur = vec3(0.0);
    float wSum = 0.0;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        vec2 off = vec2(float(x), float(y)) * px * 7.5;
        vec3 s = texture(uBackdrop, clamp(vUv + off, 0.0, 1.0)).rgb;
        s = s * s * 1.45;
        blur += s;
        wSum += 1.0;
      }
    }
    blur /= max(1.0, wSum);
    vec3 orton = 1.0 - (1.0 - base.rgb) * (1.0 - clamp(blur, 0.0, 0.95));
    outColor = vec4(mix(base.rgb, orton, clamp(amt * 0.7, 0.0, 1.0)), base.a);
    return;
  }

  if (uEffectType == 19) {
    // Miniature Tilt-Shift Blur + Pop
    float band = smoothstep(0.10, 0.42, abs(vUv.y - 0.5));
    vec3 blur = vec3(0.0);
    float total = 0.0;
    float r = 4.2 * amt * band;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        blur += texture(uBackdrop, clamp(vUv + vec2(float(x), float(y)) * px * r, 0.0, 1.0)).rgb;
        total += 1.0;
      }
    }
    blur /= max(1.0, total);
    float l = dot(blur, vec3(0.2126, 0.7152, 0.0722));
    vec3 pop = clamp(mix(vec3(l), blur, 1.0 + 0.25 * amt), 0.0, 1.0);
    outColor = vec4(pop, base.a);
    return;
  }

  if (uEffectType == 20) {
    // 16mm Gate Weave & Projector Flicker
    float wx = sin(uTime * 9.1 + sin(uTime * 23.0)) * 0.0022 * amt;
    float wy = cos(uTime * 11.7) * 0.0028 * amt;
    vec2 suv = clamp((vUv - 0.5) / (1.0 + 0.015 * amt) + 0.5 + vec2(wx, wy), 0.0, 1.0);
    vec3 col = texture(uBackdrop, suv).rgb;
    float flicker = 1.0 + (hash12(vec2(floor(uTime * 24.0), 3.1)) - 0.5) * 0.09 * amt;
    float g = (hash12(vUv * uCanvasSize + uTime * 97.0) - 0.5) * 0.08 * amt;
    outColor = vec4(clamp(col * flicker + g, 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 21) {
    // Directional Motion Blur
    vec2 vel = vec2(cos(uTime * 0.7), sin(uTime * 0.7)) * 0.018 * amt;
    vec3 acc = vec3(0.0);
    for (int i = -4; i <= 4; i++) {
      float t = float(i) / 4.0;
      acc += texture(uBackdrop, clamp(vUv + vel * t, 0.0, 1.0)).rgb;
    }
    outColor = vec4(acc / 9.0, base.a);
    return;
  }

  if (uEffectType == 22) {
    // Color Isolation (Keep Warm Red/Crimson Pop)
    float l = dot(base.rgb, vec3(0.2126, 0.7152, 0.0722));
    float redness = base.r - max(base.g, base.b);
    float keep = smoothstep(0.08, 0.28, redness);
    vec3 bw = vec3(l);
    vec3 isolated = mix(bw, base.rgb * 1.12, keep);
    outColor = vec4(clamp(mix(base.rgb, isolated, clamp(amt, 0.0, 1.0)), 0.0, 1.0), base.a);
    return;
  }

  if (uEffectType == 23) {
    // Duotone (Deep Teal Shadows -> Warm Amber Highlights)
    float l = clamp(dot(base.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    vec3 shadowCol = vec3(0.05, 0.14, 0.26);
    vec3 hiCol = vec3(1.0, 0.56, 0.24);
    vec3 duo = mix(shadowCol, hiCol, smoothstep(0.05, 0.95, l));
    outColor = vec4(mix(base.rgb, duo, clamp(amt, 0.0, 1.0)), base.a);
    return;
  }

  if (uEffectType == 24) {
    // Thermal Infrared Heat Map
    float l = clamp(dot(base.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    vec3 c0 = vec3(0.08, 0.02, 0.24);
    vec3 c1 = vec3(0.15, 0.38, 0.92);
    vec3 c2 = vec3(0.96, 0.24, 0.12);
    vec3 c3 = vec3(1.0, 0.96, 0.35);
    vec3 therm = l < 0.33
      ? mix(c0, c1, l / 0.33)
      : l < 0.66
        ? mix(c1, c2, (l - 0.33) / 0.33)
        : mix(c2, c3, (l - 0.66) / 0.34);
    outColor = vec4(mix(base.rgb, therm, clamp(amt, 0.0, 1.0)), base.a);
    return;
  }

  if (uEffectType == 25) {
    // Comic Print Halftone Screen
    float cell = max(4.0, 10.0 - amt * 3.0);
    vec2 grid = floor((vUv * uCanvasSize) / cell) * cell + cell * 0.5;
    vec3 sc = texture(uBackdrop, clamp(grid / uCanvasSize, 0.0, 1.0)).rgb;
    float lum = dot(sc, vec3(0.2126, 0.7152, 0.0722));
    vec2 local = fract((vUv * uCanvasSize) / cell) - 0.5;
    float dotR = sqrt(1.0 - lum) * 0.58;
    float ink = step(length(local), dotR);
    vec3 comic = mix(vec3(0.96, 0.94, 0.88), sc * 0.35, ink);
    outColor = vec4(mix(base.rgb, comic, clamp(amt, 0.0, 1.0)), base.a);
    return;
  }

  if (uEffectType == 26) {
    // Underwater Caustics + Aqua Depth
    vec2 wave = vec2(
      sin(vUv.y * 18.0 + uTime * 2.4) * 0.004,
      cos(vUv.x * 14.0 - uTime * 1.9) * 0.004
    ) * amt;
    vec3 s = texture(uBackdrop, clamp(vUv + wave, 0.0, 1.0)).rgb;
    float caustic = pow(max(0.0, sin(vUv.x * 22.0 + uTime * 1.8) * cos(vUv.y * 19.0 - uTime * 1.4)), 4.0) * 0.22 * amt;
    vec3 aqua = s * mix(vec3(1.0), vec3(0.62, 0.94, 1.05), clamp(amt, 0.0, 1.0)) + vec3(0.15, 0.65, 0.8) * caustic;
    outColor = vec4(clamp(aqua, 0.0, 1.0), base.a);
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

const ADJUSTMENT_MASK_FRAG_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBackdrop;
uniform vec2 uCanvasSize;
uniform int uMaskKind;     // 0=radial, 1=linear, 2=luma, 3=color
uniform vec4 uGeomA;       // radial:(cx,cy,rx,ry) | linear:(sx,sy,ex,ey) | luma:(min,max,sm,0) | color:(r,g,b,tol)
uniform vec4 uGeomB;       // (rotRad, featherOrSmooth, invert, amount)
uniform int uShowOverlay;  // 1 in Preview overlay mode, forced 0 on Export

// Local Adjustment sliders
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uTemperature;
uniform float uTint;
uniform float uSaturation;
uniform float uVibrance;
uniform float uClarity;
uniform float uDehaze;
uniform float uSharpen;

vec2 toCbCr(vec3 c) {
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  return vec2(cb, cr);
}

void main() {
  vec4 base = texture(uBackdrop, vUv);
  float aspect = uCanvasSize.x / max(1.0, uCanvasSize.y);
  vec2 uiUv = vec2(vUv.x, 1.0 - vUv.y);
  float matte = 1.0;

  if (uMaskKind == 0) {
    // Elliptical Radial Gradient matching SVG overlay geometry
    vec2 d = vec2((uiUv.x - uGeomA.x) * aspect, uiUv.y - uGeomA.y);
    float c = cos(uGeomB.x);
    float s = sin(uGeomB.x);
    vec2 local = vec2(d.x * c + d.y * s, -d.x * s + d.y * c);
    vec2 rad = vec2(max(0.005, uGeomA.z * aspect), max(0.005, uGeomA.w));
    float dist = length(local / rad);
    float feath = clamp(uGeomB.y, 0.02, 1.0);
    matte = 1.0 - smoothstep(max(0.0, 1.0 - feath), 1.0, dist);
  } else if (uMaskKind == 1) {
    // Linear Gradient: 1.0 at start (sx,sy) -> 0.0 at end (ex,ey)
    vec2 a = vec2(uGeomA.x * aspect, uGeomA.y);
    vec2 b = vec2(uGeomA.z * aspect, uGeomA.w);
    vec2 p = vec2(uiUv.x * aspect, uiUv.y);
    vec2 dir = b - a;
    float len = max(0.001, length(dir));
    float proj = dot(p - a, dir / len) / len;
    float feath = clamp(uGeomB.y, 0.05, 1.5);
    float halfW = 0.5 * feath;
    matte = 1.0 - smoothstep(0.5 - halfW, 0.5 + halfW, proj);
  } else if (uMaskKind == 2) {
    // Luminance Range
    float luma = dot(base.rgb, vec3(0.2126, 0.7152, 0.0722));
    float sm = max(0.005, uGeomA.z);
    matte = smoothstep(uGeomA.x - sm, uGeomA.x + sm, luma) *
            (1.0 - smoothstep(uGeomA.y - sm, uGeomA.y + sm, luma));
  } else if (uMaskKind == 3) {
    // Color Range (YCbCr + gentle luma weighting)
    vec3 targetCol = uGeomA.xyz;
    float dChroma = distance(toCbCr(base.rgb), toCbCr(targetCol));
    float lumaDiff = abs(dot(base.rgb - targetCol, vec3(0.2126, 0.7152, 0.0722)));
    float d = dChroma + lumaDiff * 0.22;
    float tol = clamp(uGeomA.w, 0.01, 1.0) * 0.52;
    float sm = max(0.005, uGeomB.y * 0.42);
    matte = 1.0 - smoothstep(tol, tol + sm, d);
  }

  if (uGeomB.z > 0.5) {
    matte = 1.0 - matte;
  }

  float w = clamp(matte * uGeomB.w, 0.0, 2.0);
  vec3 col = base.rgb;

  if (w > 0.001) {
    if (uSharpen > 0.005 || abs(uClarity) > 0.005) {
      vec2 px = 1.0 / max(vec2(1.0), uCanvasSize);
      vec2 off = px * (abs(uClarity) > 0.005 ? 2.5 : 1.0);
      vec3 blur = (
        texture(uBackdrop, clamp(vUv + vec2(off.x, 0.0), 0.0, 1.0)).rgb +
        texture(uBackdrop, clamp(vUv - vec2(off.x, 0.0), 0.0, 1.0)).rgb +
        texture(uBackdrop, clamp(vUv + vec2(0.0, off.y), 0.0, 1.0)).rgb +
        texture(uBackdrop, clamp(vUv - vec2(0.0, off.y), 0.0, 1.0)).rgb
      ) * 0.25;
      if (uSharpen > 0.005) {
        col = clamp(col + (col - blur) * (uSharpen * w * 1.8), 0.0, 1.0);
      }
      if (abs(uClarity) > 0.005) {
        float lumC = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float midMask = clamp(4.0 * lumC * (1.0 - lumC), 0.15, 1.0);
        col = clamp(col + (col - blur) * (uClarity * w * 0.85 * midMask), 0.0, 1.0);
      }
    }

    col *= pow(2.0, uExposure * w);
    float bL = dot(clamp(col, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
    col += vec3(uHighlights * w * 0.35 * smoothstep(0.45, 0.92, bL));
    col += vec3(uShadows * w * 0.35 * (1.0 - smoothstep(0.08, 0.55, bL)));
    col += vec3(uWhites * w * 0.28 * smoothstep(0.68, 1.0, bL));
    col += vec3(uBlacks * w * 0.28 * (1.0 - smoothstep(0.0, 0.32, bL)));

    if (abs(uDehaze) > 0.005) {
      float dh = uDehaze * w * 0.38;
      col = clamp((col - 0.12 * dh) / max(0.25, 1.0 - 0.22 * dh), 0.0, 1.5);
    }

    col = (col - 0.5) * (1.0 + uContrast * w) + 0.5;
    col.r += uTemperature * w * 0.14;
    col.b -= uTemperature * w * 0.14;
    col.g += uTint * w * 0.12;

    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    if (abs(uVibrance) > 0.005) {
      float maxC = max(col.r, max(col.g, col.b));
      float minC = min(col.r, min(col.g, col.b));
      float vibW = (1.0 - (maxC - minC)) * uVibrance * w;
      col = mix(vec3(luma), col, max(0.0, 1.0 + vibW));
    }
    col = mix(vec3(luma), col, max(0.0, 1.0 + (uSaturation + max(0.0, uDehaze) * 0.18) * w));
    col = clamp(col, 0.0, 1.0);
  }

  if (uShowOverlay == 1) {
    col = mix(col, vec3(0.90, 0.08, 0.16), clamp(matte * 0.52, 0.0, 0.65));
  }

  outColor = vec4(col, base.a);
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
  private maskProg: WebGLProgram;

  private uniformLocs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private sourceTexSize = { w: 0, h: 0 };
  private textTexSize = { w: 0, h: 0 };
  private lastTextCacheKey = "";
  private useFloatFbo = false;

  private pingA: PingPongBuffer;
  private pingB: PingPongBuffer;
  private transFromBuf: PingPongBuffer;
  private transToBuf: PingPongBuffer;
  private maskScratchBuf: PingPongBuffer;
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
    // Enable 16-bit half-float FBOs for banding-free multi-pass color grading & masking
    this.useFloatFbo = Boolean(gl.getExtension("EXT_color_buffer_float"));

    this.layerProg = this.createProgram(VERTEX_SHADER, LAYER_FRAG_SHADER);
    this.effectProg = this.createProgram(VERTEX_SHADER, EFFECT_FRAG_SHADER);
    this.transitionProg = this.createProgram(VERTEX_SHADER, TRANSITION_FRAG_SHADER);
    this.blitProg = this.createProgram(VERTEX_SHADER, BLIT_FRAG_SHADER);
    this.maskProg = this.createProgram(VERTEX_SHADER, ADJUSTMENT_MASK_FRAG_SHADER);

    this.sourceTex = this.createTexture2D();
    this.textTex = this.createTexture2D();
    this.identityLutTex = this.createIdentityLut3D();

    this.pingA = this.createPingPong(this.width, this.height);
    this.pingB = this.createPingPong(this.width, this.height);
    this.transFromBuf = this.createPingPong(this.width, this.height);
    this.transToBuf = this.createPingPong(this.width, this.height);
    this.maskScratchBuf = this.createPingPong(this.width, this.height);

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
    this.destroyPingPong(this.maskScratchBuf);
    this.pingA = this.createPingPong(w, h);
    this.pingB = this.createPingPong(w, h);
    this.transFromBuf = this.createPingPong(w, h);
    this.transToBuf = this.createPingPong(w, h);
    this.maskScratchBuf = this.createPingPong(w, h);
    this.lastTextCacheKey = "";
  }

  private u(prog: WebGLProgram, name: string): WebGLUniformLocation | null {
    let cache = this.uniformLocs.get(prog);
    if (!cache) {
      cache = new Map();
      this.uniformLocs.set(prog, cache);
    }
    let loc = cache.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(prog, name);
      cache.set(name, loc);
    }
    return loc;
  }

  private uploadTexture2DFast(
    tex: WebGLTexture,
    unit: number,
    src: TexImageSource,
    w: number,
    h: number,
    tracker: { w: number; h: number },
  ) {
    const gl = this.gl;
    gl.activeTexture(unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (tracker.w === w && tracker.h === h) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      tracker.w = w;
      tracker.h = h;
    }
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
    if (this.useFloatFbo) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (this.useFloatFbo && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      this.useFloatFbo = false;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    }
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
    options?: { forExport?: boolean; activeMaskId?: string | null; showMaskOverlay?: boolean },
  ) {
    const gl = this.gl;
    const forExport = options?.forExport ?? false;
    const activeMaskId = options?.activeMaskId ?? null;
    const showMaskOverlay = !forExport && (options?.showMaskOverlay ?? false);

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

      this.uploadTexture2DFast(
        this.sourceTex,
        gl.TEXTURE1,
        sourceEl,
        srcW,
        srcH,
        this.sourceTexSize,
      );

      const localSec = Math.max(0, timeSec - clip.start_sec);
      const tr = evaluateClipTransform(clip, localSec);
      const lut = this.resolveLut(clip.color?.lut_path);

      const activeTrans = resolveClipTransitionAtTime(state, clip, timeSec);
      if (!activeTrans) {
        this.drawLayerPass(readBuf.tex, writeBuf.fbo, this.sourceTex, srcW, srcH, tr, clip, lut, false, localSec);
        swap();
        if (clip.adjustment_masks && clip.adjustment_masks.length > 0) {
          for (const mask of clip.adjustment_masks) {
            if (!mask.enabled) continue;
            const showRed = showMaskOverlay && activeMaskId === mask.id;
            this.drawAdjustmentMaskPass(readBuf.tex, writeBuf.fbo, mask, showRed);
            swap();
          }
        }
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
        false,
        localSec,
      );
      let fromBuf = this.transFromBuf;
      if (clip.adjustment_masks && clip.adjustment_masks.length > 0) {
        let scratch = this.maskScratchBuf;
        for (const mask of clip.adjustment_masks) {
          if (!mask.enabled) continue;
          const showRed = showMaskOverlay && activeMaskId === mask.id;
          this.drawAdjustmentMaskPass(fromBuf.tex, scratch.fbo, mask, showRed);
          const tmp = fromBuf;
          fromBuf = scratch;
          scratch = tmp;
        }
      }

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
            this.uploadTexture2DFast(
              this.sourceTex,
              gl.TEXTURE1,
              toEl,
              toW,
              toH,
              this.sourceTexSize,
            );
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
              false,
              toLocal,
            );
            let toBuf = this.transToBuf;
            if (toClip.adjustment_masks && toClip.adjustment_masks.length > 0) {
              // Ensure we don't alias fromBuf
              let scratch = fromBuf === this.maskScratchBuf ? this.transFromBuf : this.maskScratchBuf;
              for (const mask of toClip.adjustment_masks) {
                if (!mask.enabled) continue;
                const showRed = showMaskOverlay && activeMaskId === mask.id;
                this.drawAdjustmentMaskPass(toBuf.tex, scratch.fbo, mask, showRed);
                const tmp = toBuf;
                toBuf = scratch;
                scratch = tmp;
              }
            }
            toTex = toBuf.tex;
          }
        }
      }

      this.drawTransitionPass(
        fromBuf.tex,
        toTex,
        writeBuf.fbo,
        transitionIdToInt(activeTrans.transitionId),
        activeTrans.progress,
      );
      swap();
    }

    // 1.5 Adjustment Layers (apply full Color Grade, LUT, HSL, Wheels, Tone Curve, and Lightroom Masks over the entire composite below)
    const activeAdjustments = state.clips
      .filter((clip) => {
        if (clip.kind.type !== "adjustment") return false;
        if (timeSec < clip.start_sec || timeSec > clip.start_sec + clip.duration_sec) return false;
        const tr = trackById.get(clip.track_id);
        return !tr || tr.visible;
      })
      .sort((a, b) => (trackIndex.get(a.track_id) ?? 0) - (trackIndex.get(b.track_id) ?? 0));

    for (const adj of activeAdjustments) {
      const localSec = Math.max(0, timeSec - adj.start_sec);
      const evalTr = evaluateClipTransform(adj, localSec);
      const adjTr: EvaluatedTransform = {
        x: 0,
        y: 0,
        scale: 1,
        rotation_deg: 0,
        flip_h: false,
        flip_v: false,
        opacity: evalTr.opacity,
        blend_mode: evalTr.blend_mode || "normal",
      };
      const adjLut = this.resolveLut(adj.color?.lut_path);
      this.drawLayerPass(
        readBuf.tex,
        writeBuf.fbo,
        readBuf.tex,
        this.width,
        this.height,
        adjTr,
        adj,
        adjLut,
        true,
        localSec,
      );
      swap();
      if (adj.adjustment_masks && adj.adjustment_masks.length > 0) {
        for (const mask of adj.adjustment_masks) {
          if (!mask.enabled) continue;
          const showRed = showMaskOverlay && activeMaskId === mask.id;
          this.drawAdjustmentMaskPass(readBuf.tex, writeBuf.fbo, mask, showRed);
          swap();
        }
      }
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

    // 3. Text clips rendered crisp on Canvas2D -> uploaded to WebGL2 overlay pass (cached when static)
    const activeTexts = state.clips.filter((clip) => {
      if (clip.kind.type !== "text") return false;
      if (timeSec < clip.start_sec || timeSec > clip.start_sec + clip.duration_sec) return false;
      const tr = trackById.get(clip.track_id);
      return !tr || tr.visible;
    });

    if (activeTexts.length > 0) {
      const cacheKey = this.computeTextCacheKey(activeTexts, timeSec);
      if (cacheKey !== this.lastTextCacheKey) {
        this.renderTextLayerToCanvas(activeTexts, timeSec);
        this.uploadTexture2DFast(
          this.textTex,
          gl.TEXTURE1,
          this.textCanvas,
          this.width,
          this.height,
          this.textTexSize,
        );
        this.lastTextCacheKey = cacheKey;
      }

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
          highlights: 0,
          shadows: 0,
          whites: 0,
          blacks: 0,
          temperature: 0,
          tint: 0,
          vibrance: 0,
          clarity: 0,
          dehaze: 0,
          vignette: 0,
          sharpen: 0,
          fade: 0,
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
        adjustment_masks: [],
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
    gl.uniform1i(this.u(this.blitProg, "uTex"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private computeTextCacheKey(textClips: Clip[], timeSec: number): string {
    return (
      `${this.width}x${this.height}|` +
      textClips
        .map((c) => {
          if (c.kind.type !== "text") return c.id;
          const tk = c.kind;
          const anim = tk.animation || "none";
          const local = Math.max(0, timeSec - c.start_sec);
          const animBucket =
            anim === "none" && (!tk.template_id || tk.template_id === "none")
              ? 0
              : Math.round(local * 60);
          const tr = evaluateClipTransform(c, local);
          return `${c.id}:${tk.content}:${tk.subtitle || ""}:${tk.template_id || ""}:${tk.accent_color || ""}:${tk.letter_spacing ?? ""}:${tk.font_family}:${tk.font_size}:${tk.color}:${tk.bg_color}:${tk.stroke_color}:${tk.stroke_width}:${anim}:${animBucket}:${tr.x.toFixed(3)},${tr.y.toFixed(3)},${tr.scale.toFixed(3)},${tr.rotation_deg.toFixed(2)},${tr.opacity.toFixed(3)}`;
        })
        .join("|")
    );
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
    sourceIsFbo = false,
    localSec = 0,
  ) {
    const gl = this.gl;
    const p = this.layerProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, backdropTex);
    gl.uniform1i(this.u(p, "uBackdrop"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.uniform1i(this.u(p, "uSource"), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, lut ? lut.tex : this.identityLutTex);
    gl.uniform1i(this.u(p, "uLutTex"), 2);

    gl.uniform2f(this.u(p, "uCanvasSize"), this.width, this.height);
    gl.uniform2f(this.u(p, "uSourceSize"), srcW, srcH);
    gl.uniform2f(this.u(p, "uTranslate"), tr.x, tr.y);
    gl.uniform1f(this.u(p, "uScale"), tr.scale);
    gl.uniform1f(this.u(p, "uRotation"), (tr.rotation_deg * Math.PI) / 180);
    gl.uniform2f(this.u(p, "uFlip"), tr.flip_h ? -1 : 1, tr.flip_v ? -1 : 1);
    gl.uniform1f(this.u(p, "uOpacity"), tr.opacity);
    gl.uniform1i(this.u(p, "uBlendMode"), blendModeToInt(tr.blend_mode));
    gl.uniform1i(this.u(p, "uSourceIsFbo"), sourceIsFbo ? 1 : 0);

    const mbAmt = clip.transform?.motion_blur ?? 0;
    if (!sourceIsFbo && mbAmt > 0.01 && clip.keyframes && clip.keyframes.length >= 2) {
      const dt = 1 / 60;
      const prevTr = evaluateClipTransform(clip, Math.max(0, localSec - dt));
      const nextTr = evaluateClipTransform(clip, Math.min(clip.duration_sec, localSec + dt));
      const shutter = mbAmt * 1.4;
      const vx = (nextTr.x - prevTr.x) * 0.5 * shutter;
      const vy = (nextTr.y - prevTr.y) * 0.5 * shutter;
      const vs = ((nextTr.scale - prevTr.scale) / Math.max(0.2, tr.scale)) * 0.8 * shutter;
      gl.uniform3f(this.u(p, "uMotionBlur"), vx, vy, vs);
    } else {
      gl.uniform3f(this.u(p, "uMotionBlur"), 0, 0, 0);
    }

    const c = clip.color;
    gl.uniform1f(this.u(p, "uExposure"), c?.exposure ?? 0);
    gl.uniform1f(this.u(p, "uBrightness"), c?.brightness ?? 0);
    gl.uniform1f(this.u(p, "uContrast"), c?.contrast ?? 0);
    gl.uniform1f(this.u(p, "uSaturation"), c?.saturation ?? 0);
    gl.uniform1f(this.u(p, "uHighlights"), c?.highlights ?? 0);
    gl.uniform1f(this.u(p, "uShadows"), c?.shadows ?? 0);
    gl.uniform1f(this.u(p, "uWhites"), c?.whites ?? 0);
    gl.uniform1f(this.u(p, "uBlacks"), c?.blacks ?? 0);
    gl.uniform1f(this.u(p, "uTemperature"), c?.temperature ?? 0);
    gl.uniform1f(this.u(p, "uTint"), c?.tint ?? 0);
    gl.uniform1f(this.u(p, "uVibrance"), c?.vibrance ?? 0);
    gl.uniform1f(this.u(p, "uClarity"), c?.clarity ?? 0);
    gl.uniform1f(this.u(p, "uDehaze"), c?.dehaze ?? 0);
    gl.uniform1f(this.u(p, "uVignette"), c?.vignette ?? 0);
    gl.uniform1f(this.u(p, "uSharpen"), c?.sharpen ?? 0);
    gl.uniform1f(this.u(p, "uFade"), c?.fade ?? 0);

    gl.uniform1i(this.u(p, "uHasLut"), lut ? 1 : 0);
    gl.uniform1f(this.u(p, "uLutSize"), lut ? lut.size : 2);
    gl.uniform1f(this.u(p, "uLutIntensity"), c?.lut_intensity ?? 1);

    const h = c?.hsl;
    const hslVec = new Float32Array(24);
    let hasHsl = 0;
    if (h) {
      const chs = [h.red, h.orange, h.yellow, h.green, h.aqua, h.blue, h.purple, h.magenta];
      for (let i = 0; i < 8; i++) {
        const ch = chs[i];
        const hv = ch?.hue ?? 0;
        const sv = ch?.sat ?? 0;
        const lv = ch?.lum ?? 0;
        hslVec[i * 3] = hv;
        hslVec[i * 3 + 1] = sv;
        hslVec[i * 3 + 2] = lv;
        if (Math.abs(hv) > 1e-4 || Math.abs(sv) > 1e-4 || Math.abs(lv) > 1e-4) hasHsl = 1;
      }
    }
    gl.uniform1i(this.u(p, "uHasHsl"), hasHsl);
    if (hasHsl) {
      gl.uniform3fv(this.u(p, "uHsl[0]"), hslVec);
    }

    const lift = c?.lift ?? [0, 0, 0];
    const gamma = c?.gamma ?? [0, 0, 0];
    const gain = c?.gain ?? [0, 0, 0];
    const hasWheels =
      Math.abs(lift[0]) + Math.abs(lift[1]) + Math.abs(lift[2]) +
        Math.abs(gamma[0]) + Math.abs(gamma[1]) + Math.abs(gamma[2]) +
        Math.abs(gain[0]) + Math.abs(gain[1]) + Math.abs(gain[2]) >
      1e-4
        ? 1
        : 0;
    gl.uniform1i(this.u(p, "uHasWheels"), hasWheels);
    if (hasWheels) {
      gl.uniform3f(this.u(p, "uLift"), lift[0], lift[1], lift[2]);
      gl.uniform3f(this.u(p, "uGamma"), gamma[0], gamma[1], gamma[2]);
      gl.uniform3f(this.u(p, "uGain"), gain[0], gain[1], gain[2]);
    }

    const curve = c?.luma_curve ?? [0, 0.25, 0.5, 0.75, 1];
    const defCurve = [0, 0.25, 0.5, 0.75, 1];
    const hasCurve = curve.some((v, idx) => Math.abs(v - defCurve[idx]) > 1e-3) ? 1 : 0;
    gl.uniform1i(this.u(p, "uHasCurve"), hasCurve);
    if (hasCurve) {
      gl.uniform1fv(this.u(p, "uCurve[0]"), new Float32Array(curve));
    }

    const ck = clip.chroma_key;
    const [kr, kg, kb] = hexToRgb01(ck?.key_color ?? "#00FF00");
    gl.uniform1i(this.u(p, "uChromaEnabled"), ck?.enabled ? 1 : 0);
    gl.uniform3f(this.u(p, "uChromaColor"), kr, kg, kb);
    gl.uniform1f(this.u(p, "uChromaSim"), ck?.similarity ?? 0.32);
    gl.uniform1f(this.u(p, "uChromaSmooth"), ck?.smoothness ?? 0.08);
    gl.uniform1f(this.u(p, "uChromaSpill"), ck?.spill_suppression ?? 0.5);

    const m = clip.mask;
    gl.uniform1i(this.u(p, "uMaskShape"), maskShapeToInt(m?.shape ?? "none"));
    gl.uniform2f(this.u(p, "uMaskCenter"), m?.center_x ?? 0, m?.center_y ?? 0);
    gl.uniform2f(this.u(p, "uMaskSize"), m?.width ?? 0.7, m?.height ?? 0.7);
    gl.uniform1f(this.u(p, "uMaskRot"), ((m?.rotation_deg ?? 0) * Math.PI) / 180);
    gl.uniform1f(this.u(p, "uMaskFeather"), m?.feather ?? 0);
    gl.uniform1i(this.u(p, "uMaskInvert"), m?.invert ? 1 : 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawAdjustmentMaskPass(
    backdropTex: WebGLTexture,
    targetFbo: WebGLFramebuffer,
    mask: AdjustmentMask,
    showOverlay: boolean,
  ) {
    const gl = this.gl;
    const p = this.maskProg;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, backdropTex);
    gl.uniform1i(this.u(p, "uBackdrop"), 0);
    gl.uniform2f(this.u(p, "uCanvasSize"), this.width, this.height);
    gl.uniform1i(this.u(p, "uShowOverlay"), showOverlay ? 1 : 0);

    const g = mask.geometry;
    let kindInt = 0;
    let a0 = 0.5, a1 = 0.5, a2 = 0.35, a3 = 0.35;
    let b0 = 0, b1 = 0.5;
    if (g.kind === "radial_gradient") {
      kindInt = 0;
      a0 = g.center_x;
      a1 = g.center_y;
      a2 = g.radius_x;
      a3 = g.radius_y;
      b0 = (g.rotation_deg * Math.PI) / 180;
      b1 = g.feather;
    } else if (g.kind === "linear_gradient") {
      kindInt = 1;
      a0 = g.start_x;
      a1 = g.start_y;
      a2 = g.end_x;
      a3 = g.end_y;
      b1 = g.feather;
    } else if (g.kind === "luminance_range") {
      kindInt = 2;
      a0 = g.min_luma;
      a1 = g.max_luma;
      a2 = g.smoothness;
    } else if (g.kind === "color_range") {
      kindInt = 3;
      const [tr, tg, tb] = hexToRgb01(g.target_hex);
      a0 = tr;
      a1 = tg;
      a2 = tb;
      a3 = g.tolerance;
      b1 = g.smoothness;
    }

    gl.uniform1i(this.u(p, "uMaskKind"), kindInt);
    gl.uniform4f(this.u(p, "uGeomA"), a0, a1, a2, a3);
    gl.uniform4f(this.u(p, "uGeomB"), b0, b1, mask.invert ? 1 : 0, mask.amount);

    const adj = mask.adjustments;
    gl.uniform1f(this.u(p, "uExposure"), adj.exposure ?? 0);
    gl.uniform1f(this.u(p, "uContrast"), adj.contrast ?? 0);
    gl.uniform1f(this.u(p, "uHighlights"), adj.highlights ?? 0);
    gl.uniform1f(this.u(p, "uShadows"), adj.shadows ?? 0);
    gl.uniform1f(this.u(p, "uWhites"), adj.whites ?? 0);
    gl.uniform1f(this.u(p, "uBlacks"), adj.blacks ?? 0);
    gl.uniform1f(this.u(p, "uTemperature"), adj.temperature ?? 0);
    gl.uniform1f(this.u(p, "uTint"), adj.tint ?? 0);
    gl.uniform1f(this.u(p, "uSaturation"), adj.saturation ?? 0);
    gl.uniform1f(this.u(p, "uVibrance"), adj.vibrance ?? 0);
    gl.uniform1f(this.u(p, "uClarity"), adj.clarity ?? 0);
    gl.uniform1f(this.u(p, "uDehaze"), adj.dehaze ?? 0);
    gl.uniform1f(this.u(p, "uSharpen"), adj.sharpen ?? 0);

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
    gl.uniform1i(this.u(p, "uBackdrop"), 0);
    gl.uniform2f(this.u(p, "uCanvasSize"), this.width, this.height);
    gl.uniform1i(this.u(p, "uEffectType"), effectType);
    gl.uniform1f(this.u(p, "uIntensity"), intensity);
    gl.uniform1f(this.u(p, "uTime"), timeSec);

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
    gl.uniform1i(this.u(p, "uFrom"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, toTex);
    gl.uniform1i(this.u(p, "uTo"), 1);

    gl.uniform1f(this.u(p, "uProgress"), progress);
    gl.uniform1i(this.u(p, "uTransitionType"), transitionType);
    gl.uniform2f(this.u(p, "uCanvasSize"), this.width, this.height);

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
      } else if (anim === "cinematic_tracking" || anim === "editorial_fade") {
        const p = Math.min(1, local / Math.max(0.4, clip.duration_sec * 0.8));
        animAlpha = Math.min(1, local / 0.55);
        if (anim === "editorial_fade") {
          animOffsetY = (1 - Math.min(1, local / 0.5)) * 14 * scaleRatio;
          animScale = 1.0;
        } else {
          animScale = 0.97 + p * 0.04;
        }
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

      const fontWeight = anim === "cinematic_tracking" || anim === "editorial_fade" ? 500 : 700;
      ctx.font = `${fontWeight} ${fontSizePx}px "${tk.font_family || "Inter"}", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const lines = content.split("\n");
      const lineHeight = fontSizePx * 1.24;
      const totalH = lines.length * lineHeight;
      const customSpacing = tk.letter_spacing != null ? tk.letter_spacing * scaleRatio : null;
      const trackingExtra =
        customSpacing !== null
          ? customSpacing
          : anim === "cinematic_tracking"
            ? Math.min(1, local / Math.max(0.4, clip.duration_sec * 0.8)) * fontSizePx * 0.24
            : anim === "editorial_fade"
              ? fontSizePx * 0.16
              : 0;
      const maxW = Math.max(
        ...lines.map((l) => ctx.measureText(l).width + Math.max(0, l.length - 1) * trackingExtra),
        40,
      );

      const subtitle = (tk.subtitle || "").trim();
      const templateId = (tk.template_id || "none").toLowerCase();
      const accentColor = tk.accent_color || "#F5C77A";
      const subFontSize = Math.max(11, fontSizePx * 0.36);
      const subGap = subtitle ? fontSizePx * 0.36 : 0;
      const introProg = 1 - Math.pow(1 - Math.min(1, local / 0.48), 3);

      // Multi-Line Kinetic Title Templates
      if (templateId !== "none") {
        const drawTrackedLine = (
          str: string,
          yPos: number,
          sizePx: number,
          weight: number,
          trackPx: number,
          fillCol: string,
          alignLeftX?: number,
        ) => {
          ctx.save();
          ctx.font = `${weight} ${sizePx}px "${tk.font_family || "Inter"}", system-ui, sans-serif`;
          ctx.fillStyle = fillCol;
          ctx.shadowColor = "rgba(0,0,0,0.55)";
          ctx.shadowBlur = 12 * scaleRatio;
          ctx.shadowOffsetY = 2 * scaleRatio;
          const chs = Array.from(str);
          const ws = chs.map((ch) => ctx.measureText(ch).width);
          const lineW = ws.reduce((a, b) => a + b, 0) + Math.max(0, chs.length - 1) * trackPx;
          let curX = alignLeftX !== undefined ? alignLeftX : -lineW / 2;
          chs.forEach((ch, ci) => {
            ctx.fillText(ch, curX + ws[ci] / 2, yPos);
            curX += ws[ci] + trackPx;
          });
          ctx.restore();
          return lineW;
        };

        if (templateId === "cinema_lower_third") {
          const blockW = Math.max(maxW, subtitle.length * subFontSize * 0.78) + fontSizePx * 0.9;
          const blockH = totalH + (subtitle ? subFontSize + subGap : 0) + fontSizePx * 0.25;
          const leftX = -blockW / 2;
          // Animated vertical accent bar
          ctx.save();
          ctx.fillStyle = accentColor;
          ctx.shadowColor = accentColor;
          ctx.shadowBlur = 10 * scaleRatio;
          const barH = blockH * introProg;
          ctx.fillRect(leftX, -barH / 2, Math.max(3, 4.5 * scaleRatio), barH);
          ctx.restore();

          const textLeft = leftX + fontSizePx * 0.36;
          const mainY = subtitle ? -subFontSize * 0.55 : 0;
          lines.forEach((line, idx) => {
            drawTrackedLine(
              line,
              mainY - ((lines.length - 1) * lineHeight) / 2 + idx * lineHeight,
              fontSizePx,
              700,
              trackingExtra,
              tk.color || "#FFFFFF",
              textLeft,
            );
          });
          if (subtitle) {
            ctx.save();
            ctx.globalAlpha *= Math.min(1, Math.max(0, (local - 0.12) / 0.35));
            drawTrackedLine(
              subtitle.toUpperCase(),
              mainY + fontSizePx * 0.56 + subFontSize * 0.35,
              subFontSize,
              500,
              subFontSize * 0.26,
              accentColor,
              textLeft,
            );
            ctx.restore();
          }
          ctx.restore();
          continue;
        }

        if (templateId === "editorial_split") {
          const topY = subtitle ? -fontSizePx * 0.42 : 0;
          lines.forEach((line, idx) => {
            drawTrackedLine(
              line,
              topY + idx * lineHeight,
              fontSizePx,
              600,
              trackingExtra || fontSizePx * 0.14,
              tk.color || "#FFFFFF",
            );
          });
          const ruleW = Math.max(maxW * 0.72, 120 * scaleRatio) * introProg;
          ctx.save();
          ctx.fillStyle = accentColor;
          ctx.fillRect(-ruleW / 2, topY + fontSizePx * 0.56, ruleW, Math.max(1.5, 2 * scaleRatio));
          ctx.restore();
          if (subtitle) {
            ctx.save();
            ctx.globalAlpha *= Math.min(1, Math.max(0, (local - 0.14) / 0.38));
            drawTrackedLine(
              subtitle.toUpperCase(),
              topY + fontSizePx * 0.56 + subFontSize * 1.15,
              subFontSize,
              400,
              subFontSize * 0.32,
              "rgba(244,240,234,0.88)",
            );
            ctx.restore();
          }
          ctx.restore();
          continue;
        }

        if (templateId === "minimal_chapter") {
          if (subtitle) {
            drawTrackedLine(
              subtitle.toUpperCase(),
              -fontSizePx * 0.72,
              subFontSize * 0.92,
              600,
              subFontSize * 0.36,
              accentColor,
            );
          }
          lines.forEach((line, idx) => {
            drawTrackedLine(
              line,
              idx * lineHeight + (subtitle ? fontSizePx * 0.1 : 0),
              fontSizePx,
              300,
              trackingExtra || fontSizePx * 0.18,
              tk.color || "#FFFFFF",
            );
          });
          ctx.restore();
          continue;
        }

        if (templateId === "glass_badge") {
          const subW = subtitle ? subtitle.length * subFontSize * 0.82 : 0;
          const innerW = Math.max(maxW, subW) + fontSizePx * 1.3;
          const innerH = totalH + (subtitle ? subFontSize * 1.65 : 0) + fontSizePx * 0.62;
          const r = Math.min(20 * scaleRatio, innerH * 0.42);
          ctx.save();
          ctx.fillStyle = tk.bg_color || "rgba(10, 13, 20, 0.76)";
          ctx.strokeStyle = accentColor;
          ctx.lineWidth = Math.max(1, 1.5 * scaleRatio);
          ctx.beginPath();
          ctx.roundRect(-innerW / 2, -innerH / 2, innerW, innerH, r);
          ctx.fill();
          ctx.stroke();
          ctx.restore();

          const mainY = subtitle ? -subFontSize * 0.48 : 0;
          drawTrackedLine(
            lines[0] || "",
            mainY,
            fontSizePx * 0.86,
            600,
            trackingExtra || fontSizePx * 0.08,
            tk.color || "#FFFFFF",
          );
          if (subtitle) {
            drawTrackedLine(
              subtitle.toUpperCase(),
              mainY + fontSizePx * 0.56 + subFontSize * 0.25,
              subFontSize * 0.9,
              500,
              subFontSize * 0.22,
              accentColor,
            );
          }
          ctx.restore();
          continue;
        }

        if (templateId === "accent_bracket") {
          const subW = subtitle ? subtitle.length * subFontSize * 0.85 : 0;
          const boxW = (Math.max(maxW, subW) + fontSizePx * 1.1) * (0.88 + 0.12 * introProg);
          const boxH = totalH + (subtitle ? subFontSize * 1.6 : 0) + fontSizePx * 0.65;
          const arm = Math.max(12, fontSizePx * 0.34);
          ctx.save();
          ctx.strokeStyle = accentColor;
          ctx.lineWidth = Math.max(1.5, 2.2 * scaleRatio);
          const x0 = -boxW / 2;
          const x1 = boxW / 2;
          const y0 = -boxH / 2;
          const y1 = boxH / 2;
          ctx.beginPath();
          ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
          ctx.moveTo(x1 - arm, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + arm);
          ctx.moveTo(x0, y1 - arm); ctx.lineTo(x0, y1); ctx.lineTo(x0 + arm, y1);
          ctx.moveTo(x1 - arm, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - arm);
          ctx.stroke();
          ctx.restore();

          const mainY = subtitle ? -subFontSize * 0.45 : 0;
          drawTrackedLine(
            lines[0] || "",
            mainY,
            fontSizePx * 0.92,
            600,
            trackingExtra || fontSizePx * 0.14,
            tk.color || "#FFFFFF",
          );
          if (subtitle) {
            drawTrackedLine(
              subtitle.toUpperCase(),
              mainY + fontSizePx * 0.56 + subFontSize * 0.3,
              subFontSize * 0.92,
              400,
              subFontSize * 0.28,
              accentColor,
            );
          }
          ctx.restore();
          continue;
        }
      }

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
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.45)";
        ctx.shadowBlur = 12 * scaleRatio;
        ctx.shadowOffsetY = 2 * scaleRatio;
        if (tk.stroke_width && tk.stroke_width > 0.2) {
          ctx.lineWidth = tk.stroke_width * 2 * scaleRatio;
          ctx.strokeStyle = tk.stroke_color || "#000000";
          ctx.lineJoin = "round";
          ctx.strokeText(text, x, y);
        }
        ctx.fillStyle = fill;
        ctx.fillText(text, x, y);
        ctx.restore();
      };

      if (
        anim === "wave" ||
        anim === "cinematic_tracking" ||
        anim === "editorial_fade" ||
        Math.abs(trackingExtra) > 0.2
      ) {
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

      if (subtitle) {
        ctx.save();
        ctx.font = `500 ${subFontSize}px "${tk.font_family || "Inter"}", system-ui, sans-serif`;
        ctx.fillStyle = accentColor;
        ctx.shadowColor = "rgba(0,0,0,0.5)";
        ctx.shadowBlur = 10 * scaleRatio;
        ctx.fillText(subtitle.toUpperCase(), 0, totalH / 2 + subGap + subFontSize * 0.3);
        ctx.restore();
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
    this.destroyPingPong(this.maskScratchBuf);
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
    gl.deleteProgram(this.maskProg);
    this.uniformLocs.clear();
  }
}
