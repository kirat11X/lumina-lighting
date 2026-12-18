import type { LightingState } from '../types/lighting';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const val = clamp(v, 0, 1);
  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;
  let rf = 0;
  let gf = 0;
  let bf = 0;
  if (hue < 60) {
    rf = c;
    gf = x;
  } else if (hue < 120) {
    rf = x;
    gf = c;
  } else if (hue < 180) {
    gf = c;
    bf = x;
  } else if (hue < 240) {
    gf = x;
    bf = c;
  } else if (hue < 300) {
    rf = x;
    bf = c;
  } else {
    rf = c;
    bf = x;
  }
  return {
    r: Math.round((rf + m) * 255),
    g: Math.round((gf + m) * 255),
    b: Math.round((bf + m) * 255),
  };
}

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rf = clamp(r, 0, 255) / 255;
  const gf = clamp(g, 0, 255) / 255;
  const bf = clamp(b, 0, 255) / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rf) {
      h = 60 * (((gf - bf) / d) % 6);
    } else if (max === gf) {
      h = 60 * ((bf - rf) / d + 2);
    } else {
      h = 60 * ((rf - gf) / d + 4);
    }
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

/**
 * Tanner Helland approximation for blackbody color temperature (2000K..6500K).
 */
export function kelvinToRgb(kelvin: number): { r: number; g: number; b: number } {
  const k = clamp(kelvin, 1800, 10000) / 100;
  let r: number;
  let g: number;
  let b: number;

  if (k <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(k) - 161.1195681661;
    b = k <= 19 ? 0 : 138.5177312231 * Math.log(k - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
    b = 255;
  }

  return {
    r: clamp(Math.round(r), 0, 255),
    g: clamp(Math.round(g), 0, 255),
    b: clamp(Math.round(b), 0, 255),
  };
}

/**
 * Approximate Kelvin label when RGB is near the white/warm-white locus, otherwise null.
 */
export function estimateKelvinFromRgb(r: number, g: number, b: number): number | null {
  let bestK = 3000;
  let bestDist = Infinity;
  for (let k = 2000; k <= 6500; k += 100) {
    const sample = kelvinToRgb(k);
    const dist =
      Math.pow(r - sample.r, 2) + Math.pow(g - sample.g, 2) + Math.pow(b - sample.b, 2);
    if (dist < bestDist) {
      bestDist = dist;
      bestK = k;
    }
  }
  return bestDist < 2200 ? bestK : null;
}

/**
 * Estimates real-time current draw in mA for WS2812B LEDs (~1mA idle + ~20mA per full channel),
 * accounting for firmware power limiting (`maxMa`).
 */
export function estimateCurrentMa(state: LightingState): {
  rawMa: number;
  effectiveMa: number;
  limited: boolean;
  watts: number;
} {
  const numLeds = clamp(state.numLeds || 300, 1, 400);
  const idleMa = numLeds * 0.9;
  if (!state.on || state.brightness <= 0) {
    const raw = Math.round(idleMa);
    return { rawMa: raw, effectiveMa: raw, limited: false, watts: +(raw * 5 / 1000).toFixed(1) };
  }

  const scale = state.brightness / 255;
  let avgChannelSum = (state.r + state.g + state.b) / 255; // 0..3

  if (state.effect === 'segments' && state.segments.length > 0) {
    let totalWeighted = 0;
    let covered = 0;
    for (const seg of state.segments) {
      const count = Math.max(0, Math.min(numLeds - 1, seg.end) - Math.max(0, seg.start) + 1);
      totalWeighted += count * ((seg.r + seg.g + seg.b) / 255);
      covered += count;
    }
    avgChannelSum = covered > 0 ? totalWeighted / numLeds : avgChannelSum;
  } else if (state.effect === 'rainbow') {
    avgChannelSum = 1.5;
  } else if (state.effect === 'fire' || state.effect === 'sunset') {
    avgChannelSum = 1.35;
  } else if (state.effect === 'aurora' || state.effect === 'ocean') {
    avgChannelSum = 1.25;
  } else if (state.effect === 'comet' || state.effect === 'sparkle') {
    avgChannelSum = avgChannelSum * 0.45;
  } else if (state.effect === 'chase') {
    avgChannelSum = avgChannelSum * 0.55;
  } else if (state.effect === 'breathe') {
    avgChannelSum = avgChannelSum * 0.65;
  }

  const ledLoadMa = numLeds * avgChannelSum * 20 * scale;
  const rawMa = Math.round(idleMa + ledLoadMa);
  const maxMa = Math.max(500, state.maxMa || 4500);
  const limited = rawMa > maxMa;
  const effectiveMa = limited ? maxMa : rawMa;
  return {
    rawMa,
    effectiveMa,
    limited,
    watts: +((effectiveMa * 5) / 1000).toFixed(1),
  };
}

export function brightnessToPercent(brightness: number): number {
  return Math.round((clamp(brightness, 0, 255) / 255) * 100);
}

export function percentToBrightness(percent: number): number {
  return clamp(Math.round((clamp(percent, 0, 100) / 100) * 255), 0, 255);
}

/**
 * Generates a subtle, tasteful ambient top-wash color for the Lumina canvas.
 */
export function getAmbientColor(state: LightingState): { r: number; g: number; b: number; alpha: number } {
  if (!state.on || state.brightness <= 2) {
    return { r: 120, g: 130, b: 145, alpha: 0.02 };
  }
  let { r, g, b } = state;
  switch (state.effect) {
    case 'fire':
      r = 255;
      g = 112;
      b = 40;
      break;
    case 'sunset':
      r = 255;
      g = 118;
      b = 64;
      break;
    case 'aurora':
      r = 46;
      g = 216;
      b = 163;
      break;
    case 'ocean':
      r = 34;
      g = 158;
      b = 224;
      break;
    case 'rainbow':
      r = 128;
      g = 176;
      b = 235;
      break;
    case 'segments':
      if (state.segments.length > 0) {
        r = Math.round(state.segments.reduce((a, s) => a + s.r, 0) / state.segments.length);
        g = Math.round(state.segments.reduce((a, s) => a + s.g, 0) / state.segments.length);
        b = Math.round(state.segments.reduce((a, s) => a + s.b, 0) / state.segments.length);
      }
      break;
    default:
      break;
  }
  const intensity = 0.05 + (clamp(state.brightness, 0, 255) / 255) * 0.13;
  return { r, g, b, alpha: Number(intensity.toFixed(3)) };
}
