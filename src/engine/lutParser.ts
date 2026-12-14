export interface ParsedLut3D {
  size: number;
  data: Uint8Array; // RGBA8 packed, R-fastest, G-middle, B-slowest (matches WebGL2 TEXTURE_3D)
}

export type LutCategory = "Cinema" | "Film Stock" | "Moody" | "Editorial" | "Monochrome";

export interface BuiltinLutPreset {
  id: string;
  label: string;
  category: LutCategory;
  swatch: string;
}

export const BUILTIN_LUTS: BuiltinLutPreset[] = [
  // Cinema
  { id: "builtin:teal_orange", label: "Teal & Orange", category: "Cinema", swatch: "linear-gradient(135deg,#0E5B66,#E67E45)" },
  { id: "builtin:kodak_2383", label: "Kodak 2383 Print", category: "Cinema", swatch: "linear-gradient(135deg,#19232E,#D99A52)" },
  { id: "builtin:bleach_bypass", label: "Bleach Bypass", category: "Cinema", swatch: "linear-gradient(135deg,#252B31,#9BA6AD)" },
  { id: "builtin:blockbuster_gold", label: "Blockbuster Gold", category: "Cinema", swatch: "linear-gradient(135deg,#1D3540,#F0B35B)" },
  { id: "builtin:cyber_neon", label: "Cyber Neon", category: "Cinema", swatch: "linear-gradient(135deg,#1C1D54,#E045A9)" },
  // Film Stock
  { id: "builtin:kodak_portra", label: "Kodak Portra 400", category: "Film Stock", swatch: "linear-gradient(135deg,#8F6C56,#EBC9AE)" },
  { id: "builtin:cinestill_800t", label: "CineStill 800T", category: "Film Stock", swatch: "linear-gradient(135deg,#173F5C,#F07B56)" },
  { id: "builtin:fuji_velvia", label: "Fuji Velvia 50", category: "Film Stock", swatch: "linear-gradient(135deg,#1D6B4A,#E65540)" },
  { id: "builtin:fuji_eterna", label: "Fuji Eterna 250D", category: "Film Stock", swatch: "linear-gradient(135deg,#3C4C4B,#B5B39E)" },
  { id: "builtin:vintage_16mm", label: "Vintage 16mm", category: "Film Stock", swatch: "linear-gradient(135deg,#4B3B28,#D9BC84)" },
  // Moody
  { id: "builtin:moody_emerald", label: "Moody Emerald", category: "Moody", swatch: "linear-gradient(135deg,#0B241E,#C78E4E)" },
  { id: "builtin:filmic_warm_matte", label: "Filmic Warm Matte", category: "Moody", swatch: "linear-gradient(135deg,#1A2221,#C8A882)" },
  { id: "builtin:moody_matte", label: "Moody Matte", category: "Moody", swatch: "linear-gradient(135deg,#202229,#7F7668)" },
  { id: "builtin:arctic_cold", label: "Arctic Cyan", category: "Moody", swatch: "linear-gradient(135deg,#122938,#82BED1)" },
  { id: "builtin:emerald_cinema", label: "Emerald Night", category: "Moody", swatch: "linear-gradient(135deg,#0D2D27,#5DA686)" },
  { id: "builtin:infrared_aero", label: "Aerochrome Red", category: "Moody", swatch: "linear-gradient(135deg,#361626,#DF455E)" },
  // Editorial
  { id: "builtin:golden_hour", label: "Golden Hour", category: "Editorial", swatch: "linear-gradient(135deg,#5A361F,#F5B461)" },
  { id: "builtin:warm_pastel", label: "Warm Pastel", category: "Editorial", swatch: "linear-gradient(135deg,#8F6E65,#F4DCC8)" },
  { id: "builtin:sunset_vapor", label: "Dusk Lavender", category: "Editorial", swatch: "linear-gradient(135deg,#34244E,#E09096)" },
  // Monochrome
  { id: "builtin:noir_contrast", label: "Noir Contrast", category: "Monochrome", swatch: "linear-gradient(135deg,#0E1014,#CBD0D8)" },
  { id: "builtin:silver_gelatin", label: "Silver Gelatin", category: "Monochrome", swatch: "linear-gradient(135deg,#1C1C1C,#E3E1DB)" },
  { id: "builtin:sepia_archive", label: "Sepia Archive", category: "Monochrome", swatch: "linear-gradient(135deg,#2E2216,#D1B68E)" },
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sCurve(v: number, strength: number): number {
  const s = v * v * (3 - 2 * v);
  return v + (s - v) * strength;
}

function mixNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const VALID_LUT_IDS = new Set(BUILTIN_LUTS.map((l) => l.id));

/**
 * Generates a real 17x17x17 3D LUT volume uploaded to WebGL2 `sampler3D`.
 */
export function buildBuiltinLut(id: string): ParsedLut3D | null {
  const normalized = id === "builtin:kodak_warm" ? "builtin:kodak_2383" : id;
  if (!VALID_LUT_IDS.has(normalized)) {
    return null;
  }

  const size = 17;
  const data = new Uint8Array(size * size * size * 4);
  let ptr = 0;

  for (let bIdx = 0; bIdx < size; bIdx++) {
    const b0 = bIdx / (size - 1);
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const g0 = gIdx / (size - 1);
      for (let rIdx = 0; rIdx < size; rIdx++) {
        const r0 = rIdx / (size - 1);
        const luma = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
        const shadowW = Math.pow(1 - luma, 1.8);
        const highW = Math.pow(luma, 1.25);
        const midW = 4 * luma * (1 - luma);
        let r = r0;
        let g = g0;
        let b = b0;

        switch (normalized) {
          case "builtin:teal_orange": {
            r = sCurve(r0, 0.36) + highW * 0.11 - shadowW * 0.08;
            g = sCurve(g0, 0.28) + shadowW * 0.03 + highW * 0.02;
            b = sCurve(b0, 0.32) + shadowW * 0.14 - highW * 0.11;
            break;
          }
          case "builtin:kodak_2383": {
            const lift = 0.024;
            r = sCurve(r0, 0.48) * 1.04 + lift * 0.8 + midW * 0.02;
            g = sCurve(g0, 0.42) * 1.0 + lift * 0.6;
            b = sCurve(b0, 0.36) * 0.90 + lift * 1.1 - highW * 0.03;
            break;
          }
          case "builtin:bleach_bypass": {
            const cLuma = sCurve(luma, 0.68);
            r = mixNum(cLuma, sCurve(r0, 0.45), 0.48) * 0.99;
            g = mixNum(cLuma, sCurve(g0, 0.45), 0.48);
            b = mixNum(cLuma, sCurve(b0, 0.45), 0.50) * 1.02 + shadowW * 0.02;
            break;
          }
          case "builtin:blockbuster_gold": {
            r = sCurve(r0, 0.42) * 1.05 + highW * 0.09 - shadowW * 0.06;
            g = sCurve(g0, 0.36) + highW * 0.03 + shadowW * 0.02;
            b = sCurve(b0, 0.34) * 0.94 + shadowW * 0.12 - highW * 0.09;
            break;
          }
          case "builtin:cyber_neon": {
            r = sCurve(r0, 0.44) + highW * 0.08 - shadowW * 0.02;
            g = sCurve(g0, 0.32) * 0.91 + shadowW * 0.05;
            b = sCurve(b0, 0.40) * 1.09 + shadowW * 0.14;
            break;
          }
          case "builtin:kodak_portra": {
            // Luminous warm skin tones, gentle contrast, soft highlight shoulder
            const lift = 0.022;
            const roll = luma > 0.75 ? (luma - 0.75) * 0.14 : 0;
            r = sCurve(r0, 0.22) * 0.99 + lift * 0.8 + midW * 0.022 - roll;
            g = sCurve(g0, 0.20) * 0.985 + lift * 0.8 - roll * 0.9;
            b = sCurve(b0, 0.17) * 0.94 + lift * 0.95 - roll * 0.6;
            break;
          }
          case "builtin:moody_emerald": {
            // Deep pine-emerald shadows, muted olive foliage, warm ochre focal pop, creamy soft sky
            const greenDominance = Math.max(0, g0 - Math.max(r0, b0));
            const warmDominance = Math.max(0, r0 - b0);
            const sat = 0.74 - greenDominance * 0.28 + warmDominance * 0.22;
            const sr = mixNum(luma, r0, sat);
            const sg = mixNum(luma, g0, sat);
            const sb = mixNum(luma, b0, sat);
            const roll = luma > 0.72 ? (luma - 0.72) * 0.18 : 0;
            const lift = 0.028;
            r = sCurve(clamp01(sr), 0.34) * 0.93 + lift * 0.65 - shadowW * 0.07 + warmDominance * 0.075 - roll;
            g = sCurve(clamp01(sg), 0.32) * 0.95 + lift * 1.05 + shadowW * 0.022 - greenDominance * 0.09 - roll * 0.85;
            b = sCurve(clamp01(sb), 0.30) * 0.90 + lift * 0.95 - shadowW * 0.01 - highW * 0.02 - roll * 0.85;
            break;
          }
          case "builtin:filmic_warm_matte": {
            // Restrained cinema print with cool-neutral darks, warm earthy midtones, soft highlight rolloff
            const sat = 0.82;
            const sr = mixNum(luma, r0, sat);
            const sg = mixNum(luma, g0, sat);
            const sb = mixNum(luma, b0, sat);
            const roll = luma > 0.74 ? (luma - 0.74) * 0.16 : 0;
            const lift = 0.032;
            r = sCurve(clamp01(sr), 0.30) * 0.95 + lift * 0.95 + midW * 0.025 - shadowW * 0.03 - roll;
            g = sCurve(clamp01(sg), 0.28) * 0.94 + lift * 1.0 - roll * 0.95;
            b = sCurve(clamp01(sb), 0.26) * 0.90 + lift * 1.05 + shadowW * 0.025 - highW * 0.03 - roll * 0.8;
            break;
          }
          case "builtin:cinestill_800t": {
            // Tungsten cool shadows with warm red/amber highlights
            r = sCurve(r0, 0.35) + highW * 0.10 - shadowW * 0.09;
            g = sCurve(g0, 0.30) + shadowW * 0.02;
            b = sCurve(b0, 0.32) * 1.04 + shadowW * 0.16 - highW * 0.08;
            break;
          }
          case "builtin:fuji_velvia": {
            // Rich vivid landscape punch
            const satBoost = 1.24;
            const sr = mixNum(luma, r0, satBoost);
            const sg = mixNum(luma, g0, satBoost);
            const sb = mixNum(luma, b0, satBoost);
            r = sCurve(clamp01(sr), 0.45);
            g = sCurve(clamp01(sg), 0.45);
            b = sCurve(clamp01(sb), 0.45) + shadowW * 0.02;
            break;
          }
          case "builtin:fuji_eterna": {
            // Soft low-contrast cinema log-like finish
            const sat = 0.82;
            r = mixNum(luma, r0, sat) * 0.94 + 0.035;
            g = mixNum(luma, g0, sat) * 0.95 + 0.04;
            b = mixNum(luma, b0, sat) * 0.95 + 0.045;
            break;
          }
          case "builtin:vintage_16mm": {
            const lift = 0.055;
            r = sCurve(r0, 0.25) * 0.97 + lift * 1.1;
            g = sCurve(g0, 0.24) * 0.94 + lift * 0.95;
            b = sCurve(b0, 0.20) * 0.84 + lift * 0.7;
            break;
          }
          case "builtin:moody_matte": {
            const sat = 0.72;
            const sr = mixNum(luma, sCurve(r0, 0.38), sat);
            const sg = mixNum(luma, sCurve(g0, 0.38), sat);
            const sb = mixNum(luma, sCurve(b0, 0.38), sat);
            r = sr * 0.90 + 0.055 + shadowW * 0.01;
            g = sg * 0.90 + 0.055;
            b = sb * 0.92 + 0.06;
            break;
          }
          case "builtin:arctic_cold": {
            r = sCurve(r0, 0.30) * 0.88 - shadowW * 0.04;
            g = sCurve(g0, 0.30) * 0.99 + shadowW * 0.04;
            b = sCurve(b0, 0.28) * 1.08 + shadowW * 0.11;
            break;
          }
          case "builtin:emerald_cinema": {
            r = sCurve(r0, 0.34) * 0.90 - shadowW * 0.05;
            g = sCurve(g0, 0.36) * 1.03 + shadowW * 0.06;
            b = sCurve(b0, 0.32) * 0.96 + shadowW * 0.05 - highW * 0.04;
            break;
          }
          case "builtin:infrared_aero": {
            // Aerochrome style: foliage greens shift toward magenta/crimson
            const greenDom = Math.max(0, g0 - Math.max(r0, b0) * 0.85);
            r = clamp01(sCurve(r0, 0.3) + greenDom * 0.75);
            g = clamp01(sCurve(g0, 0.25) - greenDom * 0.45);
            b = clamp01(sCurve(b0, 0.3) + greenDom * 0.22);
            break;
          }
          case "builtin:golden_hour": {
            r = sCurve(r0, 0.28) * 1.07 + 0.02 + highW * 0.05;
            g = sCurve(g0, 0.24) * 1.01 + 0.01;
            b = sCurve(b0, 0.20) * 0.86 + shadowW * 0.04;
            break;
          }
          case "builtin:warm_pastel": {
            const sr = mixNum(luma, r0, 0.86);
            const sg = mixNum(luma, g0, 0.86);
            const sb = mixNum(luma, b0, 0.86);
            r = sr * 0.93 + 0.065;
            g = sg * 0.91 + 0.055;
            b = sb * 0.88 + 0.05;
            break;
          }
          case "builtin:sunset_vapor": {
            r = sCurve(r0, 0.30) * 1.02 + shadowW * 0.06 + highW * 0.06;
            g = sCurve(g0, 0.22) * 0.90 + 0.02;
            b = sCurve(b0, 0.28) * 1.05 + shadowW * 0.09;
            break;
          }
          case "builtin:noir_contrast": {
            const mono = sCurve(luma, 0.74);
            r = mono * 0.98 + 0.01;
            g = mono * 0.99 + 0.01;
            b = mono * 1.03 + 0.015;
            break;
          }
          case "builtin:silver_gelatin": {
            const mono = sCurve(0.28 * r0 + 0.59 * g0 + 0.13 * b0, 0.48);
            r = mono * 0.97 + 0.025;
            g = mono * 0.97 + 0.024;
            b = mono * 0.96 + 0.022;
            break;
          }
          case "builtin:sepia_archive": {
            const mono = sCurve(luma, 0.35);
            r = mono * 1.08 + 0.04;
            g = mono * 0.94 + 0.025;
            b = mono * 0.74 + 0.015;
            break;
          }
        }

        data[ptr++] = Math.round(clamp01(r) * 255);
        data[ptr++] = Math.round(clamp01(g) * 255);
        data[ptr++] = Math.round(clamp01(b) * 255);
        data[ptr++] = 255;
      }
    }
  }

  return { size, data };
}

/**
 * Parses an industry-standard `.cube` 3D LUT file into RGBA8 bytes for WebGL2 `TEXTURE_3D`.
 */
export function parseCubeLut(text: string): ParsedLut3D {
  const lines = text.split(/\r?\n/);
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const entries: number[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("TITLE")) continue;
    if (line.startsWith("LUT_3D_SIZE")) {
      const parts = line.split(/\s+/);
      size = parseInt(parts[1] || "0", 10);
      continue;
    }
    if (line.startsWith("DOMAIN_MIN")) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3 && p.every(Number.isFinite)) {
        domainMin = [p[0], p[1], p[2]];
      }
      continue;
    }
    if (line.startsWith("DOMAIN_MAX")) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3 && p.every(Number.isFinite)) {
        domainMax = [p[0], p[1], p[2]];
      }
      continue;
    }
    if (/^[A-Za-z_]/.test(line)) continue;

    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]);
      const g = parseFloat(parts[1]);
      const b = parseFloat(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        entries.push(r, g, b);
      }
    }
  }

  if (size < 2 || size > 65) {
    throw new Error(`Invalid LUT_3D_SIZE in .cube file (${size})`);
  }
  const expected = size * size * size;
  if (entries.length < expected * 3) {
    throw new Error(
      `Incomplete .cube LUT data: expected ${expected} RGB entries, got ${Math.floor(entries.length / 3)}`,
    );
  }

  const spanR = domainMax[0] - domainMin[0] || 1;
  const spanG = domainMax[1] - domainMin[1] || 1;
  const spanB = domainMax[2] - domainMin[2] || 1;

  const data = new Uint8Array(expected * 4);
  for (let i = 0; i < expected; i++) {
    const r = clamp01((entries[i * 3] - domainMin[0]) / spanR);
    const g = clamp01((entries[i * 3 + 1] - domainMin[1]) / spanG);
    const b = clamp01((entries[i * 3 + 2] - domainMin[2]) / spanB);
    data[i * 4] = Math.round(r * 255);
    data[i * 4 + 1] = Math.round(g * 255);
    data[i * 4 + 2] = Math.round(b * 255);
    data[i * 4 + 3] = 255;
  }

  return { size, data };
}
