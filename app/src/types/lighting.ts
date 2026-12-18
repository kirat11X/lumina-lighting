export type EffectId =
  | 'solid'
  | 'rainbow'
  | 'breathe'
  | 'chase'
  | 'fire'
  | 'aurora'
  | 'sunset'
  | 'ocean'
  | 'comet'
  | 'sparkle'
  | 'strobe'
  | 'segments';

export type RgbOrder = 'GRB' | 'RGB';

export type HardwareMode = 'esp32' | 'arduino';

export type ConnectionMode = 'wifi' | 'cloud' | 'ble' | 'bt-classic' | 'usb-serial' | 'demo';

export interface SerialDeviceItem {
  id: string;
  name: string;
  address: string;
  kind: 'bt-classic' | 'usb-serial';
  baudRate?: number;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type NavTab = 'control' | 'zones' | 'scripts' | 'device';

export interface LedSegment {
  start: number;
  end: number;
  r: number;
  g: number;
  b: number;
  label?: string;
}

export interface LightingState {
  on: boolean;
  brightness: number; // 0..255
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  effect: EffectId;
  speed: number; // 1..100
  intensity: number; // 1..100
  numLeds: number; // 1..400
  rgbOrder: RgbOrder;
  maxMa: number; // 500..10000
  activeScript: string;
  segments: LedSegment[];
}

export interface StateUpdatePayload {
  on?: boolean;
  brightness?: number;
  r?: number;
  g?: number;
  b?: number;
  hex?: string;
  effect?: EffectId;
  speed?: number;
  intensity?: number;
  numLeds?: number;
  rgbOrder?: RgbOrder;
  maxMa?: number;
  activeScript?: string;
  keepScript?: boolean;
}

export interface DeviceInfo {
  name: string;
  device: string;
  ip: string;
  mdns: string;
  ssid: string;
  rssi: number;
  mac: string;
  gpio: number;
  bleName: string;
  bleService: string;
  maxLeds: number;
  firmware: string;
  // v2.0 Cloud Relay telemetry
  cloudEnabled?: boolean;
  cloudConnected?: boolean;
  cloudBroker?: string;
  cloudPort?: number;
  cloudWssUrl?: string;
  cloudKey?: string;
}

export interface WifiNetworkItem {
  ssid: string;
  rssi: number;
  secure: boolean;
  channel: number;
}

export interface RemoteCloudConfig {
  enabled: boolean;
  broker: string;
  port: number;
  wssUrl: string;
  cloudKey: string;
  username: string;
  password: string;
}

export interface RemotePairingPayload {
  cloudKey: string;
  wssUrl: string;
  broker?: string;
  port?: number;
  ip?: string;
  username?: string;
  password?: string;
}

export interface ScriptStep {
  durationMs: number;
  on: boolean;
  effect: EffectId;
  brightness: number;
  speed: number;
  intensity?: number;
  r: number;
  g: number;
  b: number;
  label?: string;
}

export interface AutomationScript {
  id: string;
  name: string;
  description: string;
  category: 'cinema' | 'wellness' | 'focus' | 'social' | 'security' | 'custom';
  loop: boolean;
  builtin?: boolean;
  steps: ScriptStep[];
}

export interface WifiCredentialsPayload {
  ssid: string;
  password: string;
}

export interface EffectMetadata {
  id: EffectId;
  name: string;
  subtitle: string;
  swatches: [string, string, string];
  usesColor: boolean;
  animated: boolean;
}

export const BLE_DEVICE_NAME = 'Lumina-ESP32';
export const BLE_SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
export const BLE_CMD_CHAR_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
export const BLE_STATE_CHAR_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a9';

export const DEFAULT_LIGHTING_STATE: LightingState = {
  on: true,
  brightness: 168,
  r: 255,
  g: 174,
  b: 92,
  effect: 'solid',
  speed: 45,
  intensity: 60,
  numLeds: 300,
  rgbOrder: 'GRB',
  maxMa: 4500,
  activeScript: '',
  segments: [
    { start: 0, end: 99, r: 255, g: 158, b: 68, label: 'Left Wall' },
    { start: 100, end: 199, r: 255, g: 196, b: 120, label: 'Center Cove' },
    { start: 200, end: 299, r: 255, g: 142, b: 58, label: 'Right Alcove' },
  ],
};

export const EFFECT_CATALOG: EffectMetadata[] = [
  {
    id: 'solid',
    name: 'Solid',
    subtitle: 'Pure architectural tone',
    swatches: ['#FFD4A3', '#FFAE5C', '#D97B34'],
    usesColor: true,
    animated: false,
  },
  {
    id: 'breathe',
    name: 'Breathe',
    subtitle: 'Slow organic pulse',
    swatches: ['#FFE4C4', '#FF9F43', '#422814'],
    usesColor: true,
    animated: true,
  },
  {
    id: 'sunset',
    name: 'Sunset',
    subtitle: 'Amber horizon drift',
    swatches: ['#FFBE55', '#FF5E3A', '#6D1D3B'],
    usesColor: false,
    animated: true,
  },
  {
    id: 'fire',
    name: 'Fireplace',
    subtitle: 'Warm ember flicker',
    swatches: ['#FFD074', '#FF521B', '#541005'],
    usesColor: false,
    animated: true,
  },
  {
    id: 'aurora',
    name: 'Aurora',
    subtitle: 'Northern curtain veil',
    swatches: ['#2ED8A3', '#1D9BF0', '#5B45B8'],
    usesColor: false,
    animated: true,
  },
  {
    id: 'ocean',
    name: 'Ocean',
    subtitle: 'Deep coastal swell',
    swatches: ['#5BE7F5', '#0D78B8', '#08254A'],
    usesColor: false,
    animated: true,
  },
  {
    id: 'rainbow',
    name: 'Spectrum',
    subtitle: 'Continuous prism flow',
    swatches: ['#FF6B6B', '#4ECDC4', '#5B8DEF'],
    usesColor: false,
    animated: true,
  },
  {
    id: 'comet',
    name: 'Comet',
    subtitle: 'Luminous trailing arc',
    swatches: ['#FFFFFF', '#FFAD5A', '#1A1D22'],
    usesColor: true,
    animated: true,
  },
  {
    id: 'chase',
    name: 'Chase',
    subtitle: 'Rhythmic runner wave',
    swatches: ['#FFE8C2', '#E88D38', '#22262D'],
    usesColor: true,
    animated: true,
  },
  {
    id: 'sparkle',
    name: 'Sparkle',
    subtitle: 'Subtle crystalline glint',
    swatches: ['#FFFFFF', '#F6D399', '#2A2520'],
    usesColor: true,
    animated: true,
  },
  {
    id: 'strobe',
    name: 'Pulse Strobe',
    subtitle: 'High-contrast flash',
    swatches: ['#FFFFFF', '#D1D8E3', '#131518'],
    usesColor: true,
    animated: true,
  },
  {
    id: 'segments',
    name: 'Zones',
    subtitle: 'Per-zone painted strip',
    swatches: ['#FF9E44', '#4DB6AC', '#5C8AE6'],
    usesColor: false,
    animated: false,
  },
];

export interface CuratedScene {
  id: string;
  name: string;
  caption: string;
  r: number;
  g: number;
  b: number;
  brightness: number;
  effect: EffectId;
  speed?: number;
  intensity?: number;
  kelvin?: number;
}

export const CURATED_SCENES: CuratedScene[] = [
  {
    id: 'candle',
    name: 'Candlelight',
    caption: '2200K warm',
    r: 255,
    g: 147,
    b: 44,
    brightness: 115,
    effect: 'breathe',
    speed: 18,
    kelvin: 2200,
  },
  {
    id: 'atelier',
    name: 'Atelier Warm',
    caption: '2700K gallery',
    r: 255,
    g: 179,
    b: 102,
    brightness: 185,
    effect: 'solid',
    kelvin: 2700,
  },
  {
    id: 'daylight',
    name: 'Studio Day',
    caption: '5000K crisp',
    r: 245,
    g: 243,
    b: 238,
    brightness: 220,
    effect: 'solid',
    kelvin: 5000,
  },
  {
    id: 'hearth',
    name: 'Hearth',
    caption: 'Ember motion',
    r: 255,
    g: 102,
    b: 28,
    brightness: 145,
    effect: 'fire',
    speed: 42,
    intensity: 65,
  },
  {
    id: 'nordic',
    name: 'Nordic Calm',
    caption: 'Aurora drift',
    r: 46,
    g: 216,
    b: 163,
    brightness: 140,
    effect: 'aurora',
    speed: 30,
    intensity: 55,
  },
  {
    id: 'dusk',
    name: 'Golden Dusk',
    caption: 'Horizon glow',
    r: 255,
    g: 112,
    b: 64,
    brightness: 155,
    effect: 'sunset',
    speed: 26,
    intensity: 60,
  },
];
