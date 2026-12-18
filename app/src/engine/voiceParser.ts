import type { AutomationScript, EffectId, LightingState, StateUpdatePayload } from '../types/lighting';
import { clamp, kelvinToRgb, percentToBrightness } from '../utils/color';

export interface VoiceParseResult {
  matched: boolean;
  summary: string;
  stateUpdate?: StateUpdatePayload;
  runScriptId?: string;
  runScriptName?: string;
  stopScript?: boolean;
}

interface ColorEntry {
  names: string[];
  r: number;
  g: number;
  b: number;
  display: string;
}

const COLOR_DICTIONARY: ColorEntry[] = [
  // Whites & color temperatures (ordered longer phrases first)
  { names: ['warm white', 'soft white', 'cozy white', 'incandescent'], ...kelvinToRgb(2700), display: 'Warm White (2700K)' },
  { names: ['candlelight', 'candle light', 'candle'], ...kelvinToRgb(2100), display: 'Candlelight (2100K)' },
  { names: ['cool white', 'cold white', 'ice white'], ...kelvinToRgb(6000), display: 'Cool White (6000K)' },
  { names: ['daylight', 'day light', 'natural white', 'neutral white', 'studio white'], ...kelvinToRgb(5000), display: 'Daylight (5000K)' },
  { names: ['pure white', 'bright white', 'white'], r: 255, g: 255, b: 255, display: 'Pure White' },

  // Rich named colors (35+)
  { names: ['sunset orange', 'burnt orange', 'tangerine'], r: 255, g: 94, b: 24, display: 'Sunset Orange' },
  { names: ['deep red', 'dark red', 'crimson', 'scarlet', 'ruby'], r: 214, g: 22, b: 44, display: 'Crimson' },
  { names: ['coral', 'salmon', 'peach'], r: 255, g: 118, b: 86, display: 'Coral' },
  { names: ['amber', 'honey', 'warm gold'], r: 255, g: 158, b: 28, display: 'Amber' },
  { names: ['gold', 'golden'], r: 255, g: 196, b: 46, display: 'Gold' },
  { names: ['lemon', 'sunshine', 'yellow'], r: 255, g: 224, b: 42, display: 'Yellow' },
  { names: ['lime', 'chartreuse'], r: 142, g: 245, b: 36, display: 'Lime' },
  { names: ['emerald', 'jade', 'forest green', 'forest'], r: 16, g: 196, b: 112, display: 'Emerald' },
  { names: ['mint', 'seafoam', 'sage'], r: 82, g: 235, b: 176, display: 'Mint' },
  { names: ['green'], r: 24, g: 232, b: 78, display: 'Green' },
  { names: ['turquoise', 'aqua', 'teal'], r: 18, g: 204, b: 196, display: 'Teal' },
  { names: ['ice blue', 'arctic blue', 'frost'], r: 120, g: 214, b: 255, display: 'Ice Blue' },
  { names: ['sky blue', 'azure', 'cerulean'], r: 48, g: 168, b: 255, display: 'Sky Blue' },
  { names: ['cyan'], r: 0, g: 230, b: 255, display: 'Cyan' },
  { names: ['royal blue', 'cobalt', 'deep blue', 'navy'], r: 28, g: 76, b: 255, display: 'Royal Blue' },
  { names: ['blue'], r: 26, g: 116, b: 255, display: 'Blue' },
  { names: ['indigo'], r: 78, g: 52, b: 245, display: 'Indigo' },
  { names: ['lavender', 'lilac', 'periwinkle'], r: 178, g: 142, b: 255, display: 'Lavender' },
  { names: ['violet', 'amethyst'], r: 142, g: 64, b: 255, display: 'Violet' },
  { names: ['purple', 'plum'], r: 164, g: 48, b: 255, display: 'Purple' },
  { names: ['magenta', 'fuchsia'], r: 255, g: 36, b: 198, display: 'Magenta' },
  { names: ['hot pink', 'rose', 'blush', 'pink'], r: 255, g: 78, b: 158, display: 'Rose Pink' },
  { names: ['orange'], r: 255, g: 118, b: 18, display: 'Orange' },
  { names: ['red'], r: 255, g: 28, b: 28, display: 'Red' },
];

const EFFECT_ALIASES: Array<{ id: EffectId; keywords: string[]; label: string }> = [
  { id: 'rainbow', keywords: ['rainbow', 'spectrum', 'prism'], label: 'Spectrum' },
  { id: 'fire', keywords: ['fireplace', 'fire place', 'fire', 'hearth', 'ember', 'flames'], label: 'Fireplace' },
  { id: 'aurora', keywords: ['aurora', 'northern lights', 'borealis'], label: 'Aurora' },
  { id: 'sunset', keywords: ['sunset', 'dusk', 'horizon'], label: 'Sunset' },
  { id: 'ocean', keywords: ['ocean', 'waves', 'sea', 'coastal'], label: 'Ocean' },
  { id: 'breathe', keywords: ['breathing', 'breathe', 'pulse slowly', 'calm pulse'], label: 'Breathe' },
  { id: 'chase', keywords: ['chase', 'chasing', 'runner'], label: 'Chase' },
  { id: 'comet', keywords: ['comet', 'meteor', 'shooting star'], label: 'Comet' },
  { id: 'sparkle', keywords: ['sparkle', 'twinkle', 'glitter', 'stars'], label: 'Sparkle' },
  { id: 'strobe', keywords: ['strobe', 'flash', 'flashing'], label: 'Pulse Strobe' },
  { id: 'segments', keywords: ['zones', 'segments', 'multi zone', 'multizone'], label: 'Zones' },
  { id: 'solid', keywords: ['solid', 'static', 'steady'], label: 'Solid' },
];

function includesWord(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\b)${escaped}(\\b|$)`, 'i').test(text);
}

export function parseVoiceCommand(
  rawTranscript: string,
  currentState: LightingState,
  scripts: AutomationScript[]
): VoiceParseResult {
  const text = rawTranscript.trim().toLowerCase().replace(/[^\w\s%]/g, ' ').replace(/\s+/g, ' ');
  if (!text) {
    return { matched: false, summary: 'Say a command like "warm white at 60%" or "run movie night".' };
  }

  // 1. Stop automation script
  if (
    includesWord(text, 'stop automation') ||
    includesWord(text, 'stop script') ||
    includesWord(text, 'cancel script') ||
    includesWord(text, 'stop routine') ||
    includesWord(text, 'end script')
  ) {
    return {
      matched: true,
      stopScript: true,
      summary: 'Stopped active automation script.',
    };
  }

  // 2. Check automation scripts by name or well-known trigger phrases
  const scriptSynonyms: Record<string, string[]> = {
    'movie-night': ['movie night', 'cinema mode', 'movie mode', 'watch movie'],
    'morning-wakeup': ['morning wake up', 'morning wakeup', 'wake up', 'sunrise routine', 'good morning'],
    'deep-focus': ['deep focus', 'focus mode', 'study mode', 'work mode'],
    'sunset-unwind': ['sunset unwind', 'unwind', 'evening wind down', 'relax mode', 'bedtime', 'good night routine'],
    'party-pulse': ['party pulse', 'party mode', 'party time', 'club mode'],
    'night-guard': ['night guard', 'night light', 'night mode', 'security light'],
  };

  for (const script of scripts) {
    const nameLower = script.name.toLowerCase();
    const synonyms = scriptSynonyms[script.id] || [];
    if (
      includesWord(text, nameLower) ||
      synonyms.some((phrase) => includesWord(text, phrase))
    ) {
      return {
        matched: true,
        runScriptId: script.id,
        runScriptName: script.name,
        summary: `Running "${script.name}" automation on ESP32.`,
      };
    }
  }

  // 3. Build partial state update (can combine color + brightness + effect in one sentence!)
  const update: StateUpdatePayload = {};
  const parts: string[] = [];

  // Power off (check before 'on' because "turn off" doesn't contain "on", but "lights out" etc.)
  if (
    includesWord(text, 'turn off') ||
    includesWord(text, 'switch off') ||
    includesWord(text, 'power off') ||
    includesWord(text, 'lights out') ||
    includesWord(text, 'shut off') ||
    text === 'off' ||
    includesWord(text, 'lights off')
  ) {
    update.on = false;
    parts.push('Power Off');
  } else if (
    includesWord(text, 'turn on') ||
    includesWord(text, 'switch on') ||
    includesWord(text, 'power on') ||
    includesWord(text, 'lights on') ||
    text === 'on'
  ) {
    update.on = true;
    parts.push('Power On');
  }

  // Hardware LED count: "set 300 leds", "250 bulbs", "use 400 pixels"
  const ledMatch = text.match(/\b(\d{1,3})\s*(?:leds?|bulbs?|pixels?|lights?)\b/i);
  if (ledMatch) {
    const count = clamp(parseInt(ledMatch[1], 10), 1, 400);
    update.numLeds = count;
    parts.push(`${count} LEDs`);
  }

  // Kelvin value explicitly spoken: "3000k", "2700 kelvin"
  const kelvinMatch = text.match(/\b(1[89]\d\d|[2-6]\d\d\d)\s*(?:k|kelvin)\b/i);
  if (kelvinMatch) {
    const k = clamp(parseInt(kelvinMatch[1], 10), 1800, 6500);
    const rgb = kelvinToRgb(k);
    update.r = rgb.r;
    update.g = rgb.g;
    update.b = rgb.b;
    update.on = true;
    parts.push(`${k}K White`);
  }

  // Named color match
  if (update.r === undefined) {
    for (const entry of COLOR_DICTIONARY) {
      if (entry.names.some((name) => includesWord(text, name))) {
        update.r = entry.r;
        update.g = entry.g;
        update.b = entry.b;
        update.on = true;
        parts.push(entry.display);
        break;
      }
    }
  }

  // Effect match
  for (const fx of EFFECT_ALIASES) {
    if (fx.keywords.some((kw) => includesWord(text, kw))) {
      // Avoid overriding "sunset orange" color match with sunset effect unless "effect"/"mode" or standalone
      if (fx.id === 'sunset' && includesWord(text, 'sunset orange')) {
        continue;
      }
      update.effect = fx.id;
      update.on = true;
      parts.push(`${fx.label} effect`);
      break;
    }
  }

  // If user asked for a specific color without naming an animated effect, switch from non-color effect to solid
  if (
    update.r !== undefined &&
    update.effect === undefined &&
    !['solid', 'breathe', 'comet', 'chase', 'sparkle', 'strobe'].includes(currentState.effect)
  ) {
    update.effect = 'solid';
  }

  // Brightness absolute or relative
  const pctMatch =
    text.match(/(?:brightness|dim|set|to|at)\s*(\d{1,3})\s*(?:%|percent)\b/i) ||
    text.match(/\b(\d{1,3})\s*(?:%|percent)\b/i) ||
    text.match(/(?:brightness|dim to)\s*(\d{1,3})\b/i);

  if (pctMatch) {
    const pct = clamp(parseInt(pctMatch[1], 10), 1, 100);
    update.brightness = percentToBrightness(pct);
    if (update.on !== false) update.on = true;
    parts.push(`${pct}% brightness`);
  } else if (
    includesWord(text, 'full brightness') ||
    includesWord(text, 'max brightness') ||
    includesWord(text, 'maximum brightness')
  ) {
    update.brightness = 255;
    update.on = true;
    parts.push('100% brightness');
  } else if (
    includesWord(text, 'half brightness') ||
    includesWord(text, 'medium brightness')
  ) {
    update.brightness = 128;
    update.on = true;
    parts.push('50% brightness');
  } else if (includesWord(text, 'minimum brightness') || includesWord(text, 'lowest brightness')) {
    update.brightness = 26;
    update.on = true;
    parts.push('10% brightness');
  } else if (includesWord(text, 'brighter') || includesWord(text, 'brightness up') || includesWord(text, 'increase brightness')) {
    const next = clamp(currentState.brightness + 45, 15, 255);
    update.brightness = next;
    update.on = true;
    parts.push(`Brighter (${Math.round((next / 255) * 100)}%)`);
  } else if (includesWord(text, 'dimmer') || includesWord(text, 'dim') || includesWord(text, 'brightness down') || includesWord(text, 'decrease brightness')) {
    const next = clamp(currentState.brightness - 45, 18, 255);
    update.brightness = next;
    update.on = true;
    parts.push(`Dimmer (${Math.round((next / 255) * 100)}%)`);
  }

  // Speed adjustments
  if (includesWord(text, 'faster') || includesWord(text, 'speed up')) {
    const next = clamp(currentState.speed + 20, 1, 100);
    update.speed = next;
    parts.push(`Speed ${next}`);
  } else if (includesWord(text, 'slower') || includesWord(text, 'slow down')) {
    const next = clamp(currentState.speed - 20, 1, 100);
    update.speed = next;
    parts.push(`Speed ${next}`);
  }

  if (parts.length === 0) {
    return {
      matched: false,
      summary: `Didn't recognize "${rawTranscript}". Try "warm white 60%", "aurora", or "run movie night".`,
    };
  }

  return {
    matched: true,
    stateUpdate: update,
    summary: `Applied: ${parts.join(' · ')}`,
  };
}
