export interface ParsedLut3D {
  size: number;
  data: Uint8Array; // RGBA8 packed, R-fastest, G-middle, B-slowest (matches WebGL2 TEXTURE_3D)
}

export interface BuiltinLutPreset {
  id: string;
  label: string;
}

export const BUILTIN_LUTS: BuiltinLutPreset[] = [
  { id: "builtin:teal_orange", label: "Teal & Orange" },
  { id: "builtin:kodak_warm", label: "Kodak 2383 Warm" },
  { id: "builtin:noir_contrast", label: "Noir Contrast" },
  { id: "builtin:arctic_cold", label: "Arctic Cyan" },
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sCurve(v: number, strength: number): number {
  const s = v * v * (3 - 2 * v);
  return v + (s - v) * strength;
}

/**
 * Generates a real 17x17x17 3D LUT volume uploaded to WebGL2 `sampler3D`.
 */
export function buildBuiltinLut(id: string): ParsedLut3D | null {
  const size = 17;
  const data = new Uint8Array(size * size * size * 4);

  if (
    id !== "builtin:teal_orange" &&
    id !== "builtin:kodak_warm" &&
    id !== "builtin:noir_contrast" &&
    id !== "builtin:arctic_cold"
  ) {
    return null;
  }

  let ptr = 0;
  for (let bIdx = 0; bIdx < size; bIdx++) {
    const b0 = bIdx / (size - 1);
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const g0 = gIdx / (size - 1);
      for (let rIdx = 0; rIdx < size; rIdx++) {
        const r0 = rIdx / (size - 1);
        const luma = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
        let r = r0;
        let g = g0;
        let b = b0;

        if (id === "builtin:teal_orange") {
          const shadowW = Math.pow(1 - luma, 1.8);
          const highW = Math.pow(luma, 1.2);
          r = sCurve(r0, 0.35) + highW * 0.11 - shadowW * 0.08;
          g = sCurve(g0, 0.28) + shadowW * 0.03 + highW * 0.02;
          b = sCurve(b0, 0.32) + shadowW * 0.14 - highW * 0.1;
        } else if (id === "builtin:kodak_warm") {
          const lift = 0.025;
          r = sCurve(r0, 0.45) * 1.04 + lift * 0.8 + (1 - luma) * 0.02;
          g = sCurve(g0, 0.4) * 1.0 + lift * 0.6;
          b = sCurve(b0, 0.35) * 0.91 + lift * 1.1;
        } else if (id === "builtin:noir_contrast") {
          const mono = sCurve(luma, 0.72);
          r = mono * 0.98 + 0.01;
          g = mono * 0.99 + 0.01;
          b = mono * 1.03 + 0.015;
        } else if (id === "builtin:arctic_cold") {
          const shadowW = Math.pow(1 - luma, 1.5);
          r = sCurve(r0, 0.3) * 0.88 - shadowW * 0.04;
          g = sCurve(g0, 0.3) * 0.99 + shadowW * 0.04;
          b = sCurve(b0, 0.28) * 1.08 + shadowW * 0.11;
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
