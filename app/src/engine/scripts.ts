import type { AutomationScript } from '../types/lighting';

const STORAGE_KEY = 'lumina.custom_scripts.v1';

export const BUILTIN_SCRIPTS: AutomationScript[] = [
  {
    id: 'movie-night',
    name: 'Movie Night',
    description: 'Settles the room into low-glare cinema amber with subtle breathing bias lighting.',
    category: 'cinema',
    loop: true,
    builtin: true,
    steps: [
      {
        label: 'Curtain Dim',
        durationMs: 6000,
        on: true,
        effect: 'sunset',
        brightness: 80,
        speed: 20,
        r: 255,
        g: 96,
        b: 28,
      },
      {
        label: 'Cinema Bias',
        durationMs: 14000,
        on: true,
        effect: 'breathe',
        brightness: 48,
        speed: 14,
        r: 255,
        g: 122,
        b: 40,
      },
      {
        label: 'Deep Ember',
        durationMs: 12000,
        on: true,
        effect: 'solid',
        brightness: 38,
        speed: 20,
        r: 224,
        g: 86,
        b: 26,
      },
    ],
  },
  {
    id: 'morning-wakeup',
    name: 'Morning Wake-Up',
    description: 'Progressive circadian sunrise from deep amber glow to crisp 5000K daylight.',
    category: 'wellness',
    loop: false,
    builtin: true,
    steps: [
      {
        label: 'First Light',
        durationMs: 8000,
        on: true,
        effect: 'solid',
        brightness: 40,
        speed: 25,
        r: 255,
        g: 112,
        b: 32,
      },
      {
        label: 'Golden Rise',
        durationMs: 10000,
        on: true,
        effect: 'sunset',
        brightness: 115,
        speed: 22,
        r: 255,
        g: 164,
        b: 76,
      },
      {
        label: 'Warm Morning',
        durationMs: 10000,
        on: true,
        effect: 'solid',
        brightness: 185,
        speed: 30,
        r: 255,
        g: 210,
        b: 148,
      },
      {
        label: 'Studio Daylight',
        durationMs: 15000,
        on: true,
        effect: 'solid',
        brightness: 235,
        speed: 30,
        r: 245,
        g: 244,
        b: 240,
      },
    ],
  },
  {
    id: 'deep-focus',
    name: 'Deep Focus',
    description: 'Balanced neutral-cool illumination with brief calm recovery waves for long work sessions.',
    category: 'focus',
    loop: true,
    builtin: true,
    steps: [
      {
        label: 'Clarity Work',
        durationMs: 25000,
        on: true,
        effect: 'solid',
        brightness: 210,
        speed: 30,
        r: 232,
        g: 240,
        b: 255,
      },
      {
        label: 'Eye Rest Wave',
        durationMs: 8000,
        on: true,
        effect: 'ocean',
        brightness: 135,
        speed: 20,
        r: 86,
        g: 178,
        b: 224,
      },
    ],
  },
  {
    id: 'sunset-unwind',
    name: 'Sunset Unwind',
    description: 'Transitions from twilight horizon to quiet hearth flicker and candlelight rest.',
    category: 'wellness',
    loop: true,
    builtin: true,
    steps: [
      {
        label: 'Golden Horizon',
        durationMs: 10000,
        on: true,
        effect: 'sunset',
        brightness: 145,
        speed: 22,
        r: 255,
        g: 118,
        b: 48,
      },
      {
        label: 'Quiet Hearth',
        durationMs: 12000,
        on: true,
        effect: 'fire',
        brightness: 115,
        speed: 32,
        r: 255,
        g: 96,
        b: 22,
      },
      {
        label: 'Candle Breathe',
        durationMs: 12000,
        on: true,
        effect: 'breathe',
        brightness: 72,
        speed: 16,
        r: 255,
        g: 144,
        b: 46,
      },
    ],
  },
  {
    id: 'party-pulse',
    name: 'Party Pulse',
    description: 'Dynamic lounge motion alternating aurora curtains, luminous comets, and smooth spectrum.',
    category: 'social',
    loop: true,
    builtin: true,
    steps: [
      {
        label: 'Aurora Lounge',
        durationMs: 7000,
        on: true,
        effect: 'aurora',
        brightness: 205,
        speed: 62,
        r: 46,
        g: 216,
        b: 163,
      },
      {
        label: 'Amber Comet',
        durationMs: 5000,
        on: true,
        effect: 'comet',
        brightness: 225,
        speed: 74,
        r: 255,
        g: 112,
        b: 48,
      },
      {
        label: 'Prism Flow',
        durationMs: 6000,
        on: true,
        effect: 'rainbow',
        brightness: 200,
        speed: 65,
        r: 120,
        g: 180,
        b: 255,
      },
      {
        label: 'Sparkle Lift',
        durationMs: 4500,
        on: true,
        effect: 'sparkle',
        brightness: 220,
        speed: 70,
        r: 255,
        g: 214,
        b: 138,
      },
    ],
  },
  {
    id: 'night-guard',
    name: 'Night Guard',
    description: 'Low-wattage nocturnal amber floor guide with gentle intermittent presence shimmer.',
    category: 'security',
    loop: true,
    builtin: true,
    steps: [
      {
        label: 'Night Perimeter',
        durationMs: 18000,
        on: true,
        effect: 'solid',
        brightness: 28,
        speed: 15,
        r: 255,
        g: 132,
        b: 44,
      },
      {
        label: 'Presence Drift',
        durationMs: 6000,
        on: true,
        effect: 'breathe',
        brightness: 44,
        speed: 18,
        r: 255,
        g: 148,
        b: 58,
      },
    ],
  },
];

export function loadScripts(): AutomationScript[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [...BUILTIN_SCRIPTS];
    const parsed = JSON.parse(raw) as AutomationScript[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [...BUILTIN_SCRIPTS];
    }
    return parsed;
  } catch {
    return [...BUILTIN_SCRIPTS];
  }
}

export function saveScripts(scripts: AutomationScript[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(scripts));
  } catch {
    // ignore storage quota errors
  }
}

export function createEmptyScript(): AutomationScript {
  return {
    id: `custom-${Date.now()}`,
    name: 'Custom Sequence',
    description: 'Multi-step ambient routine running autonomously on ESP32.',
    category: 'custom',
    loop: true,
    builtin: false,
    steps: [
      {
        label: 'Step 1',
        durationMs: 6000,
        on: true,
        effect: 'solid',
        brightness: 165,
        speed: 40,
        r: 255,
        g: 170,
        b: 88,
      },
      {
        label: 'Step 2',
        durationMs: 8000,
        on: true,
        effect: 'breathe',
        brightness: 110,
        speed: 24,
        r: 255,
        g: 120,
        b: 48,
      },
    ],
  };
}
