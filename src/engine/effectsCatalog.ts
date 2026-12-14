export interface EffectCatalogEntry {
  id: string;
  name: string;
  tag: "Optics" | "Motion" | "Lens" | "Framing" | "Texture" | "Analog" | "Digital" | "Stylized" | "Atmospheric";
  description: string;
}

export const EFFECT_CATALOG: EffectCatalogEntry[] = [
  {
    id: "bloom",
    name: "Cinema Bloom",
    tag: "Optics",
    description: "Softens bright highlights into a filmic optical glow across the frame.",
  },
  {
    id: "halation",
    name: "Film Halation",
    tag: "Optics",
    description: "Warm 35mm highlight bloom and horizontal anamorphic streaks.",
  },
  {
    id: "anamorphic_flare",
    name: "Anamorphic Flare",
    tag: "Optics",
    description: "Horizontal sapphire streak lens flare radiating from specular highlights.",
  },
  {
    id: "orton_glow",
    name: "Orton Dream Glow",
    tag: "Optics",
    description: "Luminous double-exposure soft focus blending crisp detail with glow.",
  },
  {
    id: "light_leaks",
    name: "Organic Light Leaks",
    tag: "Optics",
    description: "Drifting warm amber and magenta celluloid light leaks over the scene.",
  },
  {
    id: "chromatic",
    name: "Chromatic Lens",
    tag: "Optics",
    description: "Radial RGB edge dispersion simulating wide-angle vintage glass.",
  },
  {
    id: "prism",
    name: "Prism Split",
    tag: "Optics",
    description: "Mirrored kaleidoscope glass refraction blended over your footage.",
  },
  {
    id: "radial_blur",
    name: "Radial Speed Blur",
    tag: "Motion",
    description: "Directional zoom blur radiating from the center for kinetic speed ramps.",
  },
  {
    id: "camera_shake",
    name: "Camera Shake",
    tag: "Motion",
    description: "Handheld procedural camera motion and rotational micro-jitters.",
  },
  {
    id: "motion_blur",
    name: "Directional Blur",
    tag: "Motion",
    description: "Sweeping directional velocity smear for dynamic cuts and whips.",
  },
  {
    id: "tilt_shift",
    name: "Tilt-Shift Lens",
    tag: "Lens",
    description: "Selective horizontal plane focus that gives scenes a miniature scale.",
  },
  {
    id: "fisheye",
    name: "Fisheye Warp",
    tag: "Lens",
    description: "Ultra-wide barrel lens distortion for action and music-video framing.",
  },
  {
    id: "blur",
    name: "Gaussian Blur",
    tag: "Lens",
    description: "Smooth optical defocus across the full frame for transitions or backgrounds.",
  },
  {
    id: "vignette",
    name: "Dark Vignette",
    tag: "Framing",
    description: "Soft edge darkening to draw viewer attention toward the subject.",
  },
  {
    id: "letterbox",
    name: "Cinema Letterbox",
    tag: "Framing",
    description: "2.39:1 widescreen matte bars for theatrical aspect framing.",
  },
  {
    id: "grain",
    name: "35mm Film Grain",
    tag: "Texture",
    description: "Frame-by-frame animated silver-halide grain to unify digital footage.",
  },
  {
    id: "film_weave",
    name: "16mm Gate Weave",
    tag: "Analog",
    description: "Subtle projector gate float, shutter flicker, and fine organic grain.",
  },
  {
    id: "vhs",
    name: "VHS Retro",
    tag: "Analog",
    description: "Analog tape tracking wobble, soft chroma bleed, scanlines, and noise.",
  },
  {
    id: "crt",
    name: "CRT Monitor",
    tag: "Analog",
    description: "Curved broadcast tube geometry with RGB phosphor aperture scanlines.",
  },
  {
    id: "rgb_glitch",
    name: "RGB Glitch",
    tag: "Digital",
    description: "Animated horizontal scanline jitter with chromatic channel offsets.",
  },
  {
    id: "neon_edge",
    name: "Neon Edge Outline",
    tag: "Stylized",
    description: "Real-time GPU Sobel edge detection overlaid with luminous contours.",
  },
  {
    id: "color_isolation",
    name: "Color Isolation",
    tag: "Stylized",
    description: "Retains rich warm reds and crimsons while shifting the rest to monochrome.",
  },
  {
    id: "duotone",
    name: "Cinema Duotone",
    tag: "Stylized",
    description: "Maps shadows and highlights onto a stylized deep-teal and warm-amber ramp.",
  },
  {
    id: "thermal",
    name: "Thermal Infrared",
    tag: "Stylized",
    description: "False-color heat signature palette from violet shadows to white-hot peaks.",
  },
  {
    id: "halftone",
    name: "Comic Halftone",
    tag: "Stylized",
    description: "Stylized print-press dot screen pattern reactive to scene luminance.",
  },
  {
    id: "underwater",
    name: "Underwater Caustics",
    tag: "Atmospheric",
    description: "Gentle liquid refraction ripple with deep aqua tint and light caustics.",
  },
];
