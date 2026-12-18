import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { BleClient } from '@capacitor-community/bluetooth-le';
import mqtt, { type MqttClient } from 'mqtt';
import { BluetoothClassic } from '../plugins/bluetoothClassic';
import {
  BLE_CMD_CHAR_UUID,
  BLE_DEVICE_NAME,
  BLE_SERVICE_UUID,
  BLE_STATE_CHAR_UUID,
  DEFAULT_LIGHTING_STATE,
  type AutomationScript,
  type ConnectionMode,
  type ConnectionStatus,
  type DeviceInfo,
  type HardwareMode,
  type LedSegment,
  type LightingState,
  type RemoteCloudConfig,
  type SerialDeviceItem,
  type StateUpdatePayload,
  type WifiCredentialsPayload,
  type WifiNetworkItem,
} from '../types/lighting';

// Minimal Web Bluetooth typings for strict TypeScript without extra @types packages
interface WebBleCharacteristic extends EventTarget {
  value?: DataView;
  readValue(): Promise<DataView>;
  startNotifications(): Promise<WebBleCharacteristic>;
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
}

interface WebBleService {
  getCharacteristic(uuid: string): Promise<WebBleCharacteristic>;
}

interface WebBleGattServer {
  connected: boolean;
  connect(): Promise<WebBleGattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<WebBleService>;
}

interface WebBleDevice extends EventTarget {
  id: string;
  name?: string;
  gatt?: WebBleGattServer;
}

interface WebBluetoothApi {
  requestDevice(options: {
    filters?: Array<{ namePrefix?: string; name?: string; services?: string[] }>;
    optionalServices?: string[];
  }): Promise<WebBleDevice>;
}

const HOST_STORAGE_KEY = 'lumina.wifi_host.v1';
const MODE_STORAGE_KEY = 'lumina.conn_mode.v1';
const HARDWARE_STORAGE_KEY = 'lumina.hardware_mode.v1';
const ARDUINO_DEVICE_STORAGE_KEY = 'lumina.arduino_device.v1';
const CLOUD_STORAGE_KEY = 'lumina.cloud_config.v1';

export const DEFAULT_ESP32_HOST = '192.168.0.104';
export const DEFAULT_CLOUD_KEY = 'lumina-9454c5b6f8ec-86e13f';
export const DEFAULT_CLOUD_CONFIG: RemoteCloudConfig = {
  enabled: true,
  broker: 'broker.emqx.io',
  port: 1883,
  wssUrl: 'wss://broker.emqx.io:8084/mqtt',
  cloudKey: DEFAULT_CLOUD_KEY,
  username: '',
  password: '',
};

export interface DiscoverResult {
  host: string;
  info: DeviceInfo;
  method?: 'udp' | 'direct' | 'cloud' | 'subnet';
  viaCloudFallback?: boolean;
}

interface LuminaDesktopBridge {
  isElectron?: boolean;
  platform?: string;
  discoverEsp32?: (
    savedHost?: string
  ) => Promise<{ host: string; info: DeviceInfo; method?: 'udp' | 'direct' | 'subnet' } | null>;
  listSerialPorts?: () => Promise<SerialDeviceItem[]>;
  serialConnect?: (
    port: string,
    baudRate: number
  ) => Promise<{ ok: boolean; port?: string; baudRate?: number; error?: string }>;
  serialWrite?: (data: string) => Promise<{ ok: boolean; error?: string }>;
  serialDisconnect?: () => Promise<{ ok: boolean }>;
  onSerialData?: (callback: (line: string) => void) => () => void;
  onSerialClosed?: (callback: () => void) => () => void;
}

interface WebSerialPort {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface WebSerialApi {
  requestPort(): Promise<WebSerialPort>;
  getPorts(): Promise<WebSerialPort[]>;
}

export const ARDUINO_DEMO_DEVICE_INFO: DeviceInfo = {
  name: 'Lumina Uno',
  device: 'Arduino-Uno-HC05',
  ip: 'HC-05 Bluetooth',
  mdns: 'D6 · 9600 baud',
  ssid: 'Bluetooth SPP',
  rssi: -45,
  mac: '98:D3:31:HC:05',
  gpio: 6,
  bleName: 'HC-05',
  bleService: '00001101-0000-1000-8000-00805F9B34FB',
  maxLeds: 350,
  firmware: '1.0.0',
};

export const DEMO_DEVICE_INFO: DeviceInfo = {
  name: 'Lumina',
  device: 'ESP32-D0WDQ6',
  ip: DEFAULT_ESP32_HOST,
  mdns: 'lumina.local',
  ssid: 'TP-LINK_994E',
  rssi: -46,
  mac: '94:54:c5:b6:f8:ec',
  gpio: 16,
  bleName: BLE_DEVICE_NAME,
  bleService: BLE_SERVICE_UUID,
  maxLeds: 400,
  firmware: '2.1.0',
  cloudEnabled: true,
  cloudConnected: true,
  cloudBroker: 'broker.emqx.io',
  cloudPort: 1883,
  cloudWssUrl: 'wss://broker.emqx.io:8084/mqtt',
  cloudKey: DEFAULT_CLOUD_KEY,
};

export interface TransportCallbacks {
  onStateSync: (state: Partial<LightingState>) => void;
  onDeviceInfo: (info: DeviceInfo | null) => void;
  onStatusChange: (status: ConnectionStatus, message?: string) => void;
  onCloudConfigSync?: (config: RemoteCloudConfig) => void;
  onCloudOnlineChange?: (online: boolean) => void;
  onScriptStepChange?: (stepIndex: number | null) => void;
}

/**
 * Normalizes a host or full http(s) URL while preserving explicit `https://` for
 * Tailscale / Cloudflare Tunnel / reverse proxies.
 */
function normalizeHostOrUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_ESP32_HOST;
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return trimmed.replace(/\/.*$/, '');
}

function buildBaseUrl(hostOrUrl: string): string {
  const clean = normalizeHostOrUrl(hostOrUrl);
  if (/^https?:\/\//i.test(clean)) {
    return clean;
  }
  return `http://${clean}`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = 3000
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export class LuminaTransport {
  private hardwareMode: HardwareMode;
  private mode: ConnectionMode;
  private host: string;
  private status: ConnectionStatus = 'disconnected';
  private cloudConfig: RemoteCloudConfig;
  private cloudDeviceOnline = false;
  private callbacks: TransportCallbacks;

  // Throttle state for smooth color-wheel & slider dragging
  private pendingState: StateUpdatePayload | null = null;
  private throttleTimer: number | null = null;
  private lastSendAt = 0;

  // MQTT Cloud client
  private mqttClient: MqttClient | null = null;

  // BLE state
  private nativeBleDeviceId: string | null = null;
  private webBleDevice: WebBleDevice | null = null;
  private webBleCmdChar: WebBleCharacteristic | null = null;
  private webBleStateChar: WebBleCharacteristic | null = null;
  private bleWriteChain: Promise<void> = Promise.resolve();

  // Arduino Bluetooth Classic (HC-05) & USB Serial state
  private selectedArduinoDevice: SerialDeviceItem | null = null;
  private arduinoConnected = false;
  private arduinoBackend: 'capacitor-bt' | 'electron-serial' | 'web-serial' | null = null;
  private arduinoWriteChain: Promise<void> = Promise.resolve();
  private arduinoScriptTimer: number | null = null;
  private capacitorBtDataHandle: PluginListenerHandle | null = null;
  private capacitorBtLostHandle: PluginListenerHandle | null = null;
  private electronSerialDataOff: (() => void) | null = null;
  private electronSerialClosedOff: (() => void) | null = null;
  private webSerialPort: WebSerialPort | null = null;
  private webSerialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private webSerialWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private webSerialRxBuf = '';

  private textEncoder = new TextEncoder();
  private textDecoder = new TextDecoder();

  constructor(callbacks: TransportCallbacks) {
    this.callbacks = callbacks;
    this.hardwareMode = this.loadSavedHardwareMode();
    this.host = this.loadSavedHost();
    this.mode = this.loadSavedMode(this.hardwareMode);
    this.cloudConfig = this.loadSavedCloudConfig();
    this.selectedArduinoDevice = this.loadSavedArduinoDevice();
  }

  private getDesktopBridge(): LuminaDesktopBridge | undefined {
    return typeof window !== 'undefined'
      ? (window as unknown as { luminaDesktop?: LuminaDesktopBridge }).luminaDesktop
      : undefined;
  }

  private loadSavedHardwareMode(): HardwareMode {
    try {
      const saved = localStorage.getItem(HARDWARE_STORAGE_KEY);
      if (saved === 'esp32' || saved === 'arduino') return saved;
    } catch {
      // ignore
    }
    return 'esp32';
  }

  private loadSavedHost(): string {
    try {
      return localStorage.getItem(HOST_STORAGE_KEY) || DEFAULT_ESP32_HOST;
    } catch {
      return DEFAULT_ESP32_HOST;
    }
  }

  private loadSavedMode(hw: HardwareMode): ConnectionMode {
    try {
      const saved = localStorage.getItem(MODE_STORAGE_KEY) as ConnectionMode | null;
      if (hw === 'arduino') {
        if (saved === 'bt-classic' || saved === 'usb-serial' || saved === 'demo') {
          return saved;
        }
        return 'bt-classic';
      }
      if (saved === 'wifi' || saved === 'cloud' || saved === 'ble' || saved === 'demo') {
        return saved;
      }
    } catch {
      // ignore
    }
    return hw === 'arduino' ? 'bt-classic' : 'wifi';
  }

  private loadSavedArduinoDevice(): SerialDeviceItem | null {
    try {
      const raw = localStorage.getItem(ARDUINO_DEVICE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SerialDeviceItem;
        if (parsed && parsed.address) return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  }

  private persistArduinoDevice(device: SerialDeviceItem | null): void {
    this.selectedArduinoDevice = device;
    try {
      if (device) {
        localStorage.setItem(ARDUINO_DEVICE_STORAGE_KEY, JSON.stringify(device));
      } else {
        localStorage.removeItem(ARDUINO_DEVICE_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }

  private loadSavedCloudConfig(): RemoteCloudConfig {
    try {
      const raw = localStorage.getItem(CLOUD_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RemoteCloudConfig>;
        return {
          ...DEFAULT_CLOUD_CONFIG,
          ...parsed,
          cloudKey:
            typeof parsed.cloudKey === 'string' && parsed.cloudKey.trim()
              ? parsed.cloudKey.trim()
              : DEFAULT_CLOUD_CONFIG.cloudKey,
        };
      }
    } catch {
      // ignore
    }
    return { ...DEFAULT_CLOUD_CONFIG };
  }

  private persistCloudConfig(next: Partial<RemoteCloudConfig>): RemoteCloudConfig {
    this.cloudConfig = {
      ...this.cloudConfig,
      ...next,
    };
    try {
      localStorage.setItem(CLOUD_STORAGE_KEY, JSON.stringify(this.cloudConfig));
    } catch {
      // ignore
    }
    this.callbacks.onCloudConfigSync?.({ ...this.cloudConfig });
    return { ...this.cloudConfig };
  }

  private absorbCloudMetadataFromInfo(info: DeviceInfo): void {
    const patch: Partial<RemoteCloudConfig> = {};
    if (typeof info.cloudKey === 'string' && info.cloudKey.trim()) {
      patch.cloudKey = info.cloudKey.trim();
    }
    if (typeof info.cloudWssUrl === 'string' && info.cloudWssUrl.trim()) {
      patch.wssUrl = info.cloudWssUrl.trim();
    }
    if (typeof info.cloudBroker === 'string' && info.cloudBroker.trim()) {
      patch.broker = info.cloudBroker.trim();
    }
    if (typeof info.cloudPort === 'number' && info.cloudPort > 0) {
      patch.port = info.cloudPort;
    }
    if (typeof info.cloudEnabled === 'boolean') {
      patch.enabled = info.cloudEnabled;
    }
    if (Object.keys(patch).length > 0) {
      this.persistCloudConfig(patch);
    }
    if (typeof info.cloudConnected === 'boolean') {
      this.cloudDeviceOnline = info.cloudConnected;
      this.callbacks.onCloudOnlineChange?.(info.cloudConnected);
    }
  }

  public getHardwareMode(): HardwareMode {
    return this.hardwareMode;
  }

  public setHardwareMode(nextHw: HardwareMode): ConnectionMode {
    if (this.hardwareMode !== nextHw) {
      this.hardwareMode = nextHw;
      try {
        localStorage.setItem(HARDWARE_STORAGE_KEY, nextHw);
      } catch {
        // ignore
      }
    }

    if (nextHw === 'arduino') {
      if (this.mode !== 'bt-classic' && this.mode !== 'usb-serial' && this.mode !== 'demo') {
        this.setMode('bt-classic');
      }
    } else {
      if (this.mode !== 'wifi' && this.mode !== 'cloud' && this.mode !== 'ble' && this.mode !== 'demo') {
        this.setMode('wifi');
      }
    }
    return this.mode;
  }

  public getSelectedArduinoDevice(): SerialDeviceItem | null {
    return this.selectedArduinoDevice ? { ...this.selectedArduinoDevice } : null;
  }

  public getMode(): ConnectionMode {
    return this.mode;
  }

  public getHost(): string {
    return this.host;
  }

  public getStatus(): ConnectionStatus {
    return this.status;
  }

  public getCloudConfig(): RemoteCloudConfig {
    return { ...this.cloudConfig };
  }

  public isCloudDeviceOnline(): boolean {
    return this.cloudDeviceOnline;
  }

  public setCloudConfig(patch: Partial<RemoteCloudConfig>): RemoteCloudConfig {
    return this.persistCloudConfig(patch);
  }

  public setHost(rawHost: string): string {
    const clean = normalizeHostOrUrl(rawHost);
    this.host = clean;
    try {
      localStorage.setItem(HOST_STORAGE_KEY, clean);
    } catch {
      // ignore
    }
    return clean;
  }

  public setMode(mode: ConnectionMode): void {
    if (this.mode !== mode) {
      if (this.mode === 'ble') {
        this.disconnectBle().catch(() => {});
      }
      if (this.mode === 'cloud') {
        this.disconnectCloud();
      }
      if (this.mode === 'bt-classic' || this.mode === 'usb-serial') {
        this.disconnectArduino().catch(() => {});
      }
      this.mode = mode;
      try {
        localStorage.setItem(MODE_STORAGE_KEY, mode);
      } catch {
        // ignore
      }
    }
  }

  private setStatus(status: ConnectionStatus, message?: string): void {
    this.status = status;
    this.callbacks.onStatusChange(status, message);
  }

  public async connect(explicitHost?: string): Promise<boolean> {
    if (explicitHost) {
      this.setHost(explicitHost);
    }

    if (this.mode === 'demo') {
      if (this.hardwareMode === 'arduino') {
        this.setStatus('connected', 'Arduino Demo (350 LEDs)');
        this.callbacks.onDeviceInfo(ARDUINO_DEMO_DEVICE_INFO);
      } else {
        this.setStatus('connected', 'Studio Preview (Demo)');
        this.callbacks.onDeviceInfo(DEMO_DEVICE_INFO);
        this.cloudDeviceOnline = true;
        this.callbacks.onCloudOnlineChange?.(true);
      }
      return true;
    }

    if (this.mode === 'wifi') {
      return this.connectWifi();
    }

    if (this.mode === 'cloud') {
      return this.connectCloud();
    }

    if (this.mode === 'bt-classic' || this.mode === 'usb-serial') {
      return this.connectArduinoDevice(this.selectedArduinoDevice || undefined);
    }

    return this.connectBle();
  }

  private async connectWifi(): Promise<boolean> {
    const isCustomUrl = /^https?:\/\//i.test(this.host);
    const candidates = isCustomUrl
      ? [this.host]
      : Array.from(new Set([this.host, DEFAULT_ESP32_HOST, 'lumina.local'].filter(Boolean)));

    let lastError = 'Unreachable';
    for (const candidate of candidates) {
      const base = buildBaseUrl(candidate);
      this.setStatus('connecting', `Connecting to ${candidate}...`);
      try {
        const [info, state] = await Promise.all([
          fetchJsonWithTimeout<DeviceInfo>(`${base}/api/info`, {}, 3200),
          fetchJsonWithTimeout<LightingState>(`${base}/api/state`, {}, 3200),
        ]);
        const resolvedHost = isCustomUrl ? candidate : info.ip || candidate;
        this.setHost(resolvedHost);
        this.absorbCloudMetadataFromInfo(info);
        this.callbacks.onDeviceInfo(info);
        this.callbacks.onStateSync(state);
        this.setStatus('connected', isCustomUrl ? `Direct · ${candidate}` : `Wi-Fi · ${resolvedHost}`);
        return true;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Unreachable';
      }
    }

    this.setStatus('error', `Cannot reach ${this.host} (${lastError})`);
    return false;
  }

  public async refreshState(): Promise<void> {
    if (this.mode === 'wifi' && this.status === 'connected') {
      try {
        const state = await fetchJsonWithTimeout<LightingState>(
          `${buildBaseUrl(this.host)}/api/state`,
          {},
          2500
        );
        this.callbacks.onStateSync(state);
      } catch {
        // Silent retry on next poll
      }
    } else if (this.mode === 'ble' && this.status === 'connected') {
      await this.readBleState().catch(() => {});
    } else if (this.mode === 'cloud' && this.mqttClient?.connected) {
      this.publishCloudCommand({ cmd: 'sync' });
    } else if ((this.mode === 'bt-classic' || this.mode === 'usb-serial') && this.arduinoConnected) {
      await this.sendArduinoRawCommand('STATUS');
    }
  }

  // --------------------------------------------------------------------------
  // v2.0 Cloud Relay (Control From Anywhere via MQTT over WSS)
  // --------------------------------------------------------------------------

  private getCloudTopics(key: string) {
    const cleanKey = key.trim();
    const base = `lumina/v1/${cleanKey}`;
    return {
      cmd: `${base}/cmd`,
      state: `${base}/state`,
      info: `${base}/info`,
      status: `${base}/status`,
    };
  }

  public disconnectCloud(): void {
    if (this.mqttClient) {
      try {
        this.mqttClient.end(true);
      } catch {
        // ignore
      }
      this.mqttClient = null;
    }
    this.cloudDeviceOnline = false;
    this.callbacks.onCloudOnlineChange?.(false);
  }

  private async connectCloud(): Promise<boolean> {
    this.disconnectCloud();

    const key = this.cloudConfig.cloudKey.trim();
    const wssUrl = (this.cloudConfig.wssUrl || DEFAULT_CLOUD_CONFIG.wssUrl).trim();

    if (!key) {
      this.setStatus(
        'error',
        'No Cloud Key configured. Connect on Wi-Fi once or scan a Pairing QR.'
      );
      return false;
    }

    const topics = this.getCloudTopics(key);
    this.setStatus('connecting', `Linking Cloud Relay (${wssUrl})...`);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const clientId = `lumina-app-${Math.random().toString(16).slice(2, 10)}`;

      const client = mqtt.connect(wssUrl, {
        clientId,
        clean: true,
        reconnectPeriod: 3500,
        connectTimeout: 9000,
        ...(this.cloudConfig.username ? { username: this.cloudConfig.username } : {}),
        ...(this.cloudConfig.password ? { password: this.cloudConfig.password } : {}),
      });

      this.mqttClient = client;

      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      client.on('connect', () => {
        if (this.mqttClient !== client || this.mode !== 'cloud') return;
        client.subscribe([topics.state, topics.info, topics.status], { qos: 0 }, (err) => {
          if (err) {
            this.setStatus('error', `Cloud subscribe failed: ${err.message}`);
            finish(false);
            return;
          }
          this.setStatus(
            'connected',
            this.cloudDeviceOnline ? 'Cloud · ESP32 Online' : 'Cloud · Connected to Relay'
          );
          // Request fresh state + info immediately
          this.publishCloudCommand({ cmd: 'sync' });
          finish(true);
        });
      });

      client.on('message', (topic, payloadBuf) => {
        if (this.mqttClient !== client || this.mode !== 'cloud') return;
        const text = payloadBuf.toString('utf-8').trim();
        if (!text) return;

        if (topic === topics.status) {
          const online = text.toLowerCase() === 'online';
          this.cloudDeviceOnline = online;
          this.callbacks.onCloudOnlineChange?.(online);
          this.setStatus(
            'connected',
            online ? 'Cloud · ESP32 Online' : 'Cloud · ESP32 Offline'
          );
          return;
        }

        try {
          if (topic === topics.state) {
            const parsed = JSON.parse(text) as Partial<LightingState>;
            if (parsed && typeof parsed === 'object') {
              this.callbacks.onStateSync(parsed);
            }
          } else if (topic === topics.info) {
            const info = JSON.parse(text) as DeviceInfo;
            if (info && typeof info === 'object') {
              this.absorbCloudMetadataFromInfo(info);
              this.callbacks.onDeviceInfo(info);
            }
          }
        } catch {
          // Ignore malformed retained payload
        }
      });

      client.on('reconnect', () => {
        if (this.mqttClient !== client || this.mode !== 'cloud') return;
        this.setStatus('connecting', 'Reconnecting to Cloud Relay...');
      });

      client.on('error', (err) => {
        if (this.mqttClient !== client || this.mode !== 'cloud') return;
        this.setStatus('error', `Cloud Relay error: ${err.message}`);
        finish(false);
      });

      client.on('offline', () => {
        if (this.mqttClient !== client || this.mode !== 'cloud') return;
        this.setStatus('disconnected', 'Cloud Relay offline');
      });

      // Timeout safeguard
      window.setTimeout(() => {
        if (!settled) {
          this.setStatus('error', 'Cloud Relay connection timed out.');
          finish(false);
        }
      }, 10000);
    });
  }

  private publishCloudCommand(payload: object): boolean {
    if (!this.mqttClient?.connected || !this.cloudConfig.cloudKey.trim()) {
      return false;
    }
    const { cmd } = this.getCloudTopics(this.cloudConfig.cloudKey);
    this.mqttClient.publish(cmd, JSON.stringify(payload), { qos: 0 });
    return true;
  }

  // --------------------------------------------------------------------------
  // v2.0 Local Wi-Fi Scan & Remote Config Endpoints
  // --------------------------------------------------------------------------

  public async scanWifiNetworks(): Promise<WifiNetworkItem[]> {
    if (this.mode === 'demo') {
      return [
        { ssid: 'TP-LINK_994E', rssi: -47, secure: true, channel: 1 },
        { ssid: 'Studio_2.4G', rssi: -61, secure: true, channel: 6 },
        { ssid: 'Guest_Lounge', rssi: -74, secure: false, channel: 11 },
      ];
    }

    const base = buildBaseUrl(this.host);
    const res = await fetchJsonWithTimeout<{ networks?: WifiNetworkItem[] }>(
      `${base}/api/wifi/scan`,
      {},
      10000
    );
    return Array.isArray(res.networks) ? res.networks : [];
  }

  public async getRemoteConfig(): Promise<RemoteCloudConfig> {
    if (this.mode === 'demo') {
      return this.getCloudConfig();
    }
    const base = buildBaseUrl(this.host);
    const cfg = await fetchJsonWithTimeout<RemoteCloudConfig>(`${base}/api/remote`, {}, 3500);
    return this.persistCloudConfig(cfg);
  }

  public async updateRemoteConfig(
    nextCfg: Partial<RemoteCloudConfig>
  ): Promise<{ ok: boolean; config: RemoteCloudConfig; message: string }> {
    const merged = this.persistCloudConfig(nextCfg);

    if (this.mode === 'demo') {
      return {
        ok: true,
        config: merged,
        message: 'Demo mode: Cloud Relay configuration saved locally.',
      };
    }

    if (this.mode === 'wifi') {
      const base = buildBaseUrl(this.host);
      const saved = await fetchJsonWithTimeout<RemoteCloudConfig>(
        `${base}/api/remote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(merged),
        },
        4500
      );
      const updated = this.persistCloudConfig(saved);
      return {
        ok: true,
        config: updated,
        message: updated.enabled
          ? 'Cloud Relay settings saved to ESP32 NVS.'
          : 'Cloud Relay disabled on ESP32.',
      };
    }

    // In cloud/BLE mode, save locally and reconnect cloud if active
    if (this.mode === 'cloud') {
      await this.connectCloud();
      return {
        ok: true,
        config: merged,
        message: 'Updated local Cloud Relay connection settings.',
      };
    }

    return {
      ok: true,
      config: merged,
      message: 'Cloud settings saved locally. Connect over Wi-Fi to push broker changes to ESP32 NVS.',
    };
  }

  /**
   * Queries `lumina/v1/<cloudKey>/info` over MQTT WSS (with `{"cmd":"sync"}`) to learn
   * the ESP32's exact current local IP and telemetry even when LAN broadcast is blocked.
   */
  private queryInfoViaCloud(timeoutMs = 2500): Promise<DeviceInfo | null> {
    const key = this.cloudConfig.cloudKey.trim();
    const wssUrl = (this.cloudConfig.wssUrl || DEFAULT_CLOUD_CONFIG.wssUrl).trim();
    if (!key || !wssUrl) {
      return Promise.resolve(null);
    }

    const topics = this.getCloudTopics(key);

    return new Promise<DeviceInfo | null>((resolve) => {
      let settled = false;
      let timer: number | null = null;
      let tempClient: MqttClient | null = null;

      const finish = (info: DeviceInfo | null) => {
        if (settled) return;
        settled = true;
        if (timer !== null) window.clearTimeout(timer);
        if (tempClient) {
          try {
            tempClient.end(true);
          } catch {
            // ignore
          }
          tempClient = null;
        }
        resolve(info);
      };

      try {
        tempClient = mqtt.connect(wssUrl, {
          clientId: `lumina-probe-${Math.random().toString(16).slice(2, 10)}`,
          clean: true,
          reconnectPeriod: 0,
          connectTimeout: timeoutMs,
          ...(this.cloudConfig.username ? { username: this.cloudConfig.username } : {}),
          ...(this.cloudConfig.password ? { password: this.cloudConfig.password } : {}),
        });

        tempClient.on('connect', () => {
          if (!tempClient || settled) return;
          tempClient.subscribe(topics.info, { qos: 0 }, () => {
            if (!tempClient || settled) return;
            tempClient.publish(topics.cmd, JSON.stringify({ cmd: 'sync' }), { qos: 0 });
          });
        });

        tempClient.on('message', (topic, payloadBuf) => {
          if (settled || topic !== topics.info) return;
          try {
            const parsed = JSON.parse(payloadBuf.toString('utf-8')) as DeviceInfo;
            if (parsed && typeof parsed === 'object' && (parsed.ip || parsed.name === 'Lumina')) {
              finish(parsed);
            }
          } catch {
            // ignore malformed payload
          }
        });

        tempClient.on('error', () => finish(null));
      } catch {
        finish(null);
        return;
      }

      timer = window.setTimeout(() => finish(null), timeoutMs);
    });
  }

  /**
   * 4-Stage Multi-Layer Auto-Find ESP32:
   * 1. Electron Native UDP Broadcast (port 4210) + Node LAN probe (zero CORS/PNA friction)
   * 2. Parallel Priority Direct Probe (Android Capacitor & Web)
   * 3. Cloud-Assisted Live IP Lookup (auto-falls back to Cloud mode if on another network!)
   * 4. Multi-Subnet Parallel Fallback Scan (active prefix + 192.168.0 / 192.168.1 / 192.168.29)
   */
  public async discoverWifiDevice(
    onProgress?: (progressText: string) => void
  ): Promise<DiscoverResult | null> {
    const probeHost = async (candidate: string, timeoutMs = 1200): Promise<DeviceInfo | null> => {
      try {
        const info = await fetchJsonWithTimeout<DeviceInfo>(
          `${buildBaseUrl(candidate)}/api/info`,
          {},
          timeoutMs
        );
        if (
          info &&
          (info.bleService === BLE_SERVICE_UUID ||
            info.name === 'Lumina' ||
            (typeof info.device === 'string' && info.device.includes('ESP32')))
        ) {
          return info;
        }
        return null;
      } catch {
        return null;
      }
    };

    const raceFirstHit = <T>(promises: Array<Promise<T | null>>): Promise<T | null> =>
      new Promise((resolve) => {
        let remaining = promises.length;
        if (remaining === 0) {
          resolve(null);
          return;
        }
        let won = false;
        for (const p of promises) {
          p.then((res) => {
            if (res && !won) {
              won = true;
              resolve(res);
            } else {
              remaining -= 1;
              if (remaining === 0 && !won) resolve(null);
            }
          }).catch(() => {
            remaining -= 1;
            if (remaining === 0 && !won) resolve(null);
          });
        }
      });

    // Stage 1: Desktop Electron Native UDP Broadcast + LAN Probe
    const desktopBridge =
      typeof window !== 'undefined'
        ? (window as unknown as { luminaDesktop?: LuminaDesktopBridge }).luminaDesktop
        : undefined;

    if (desktopBridge?.discoverEsp32) {
      onProgress?.('Broadcasting UDP discovery on local network...');
      try {
        const nativeHit = await desktopBridge.discoverEsp32(this.host);
        if (nativeHit && nativeHit.info) {
          const resolved = nativeHit.info.ip || nativeHit.host;
          this.setHost(resolved);
          this.absorbCloudMetadataFromInfo(nativeHit.info);
          this.callbacks.onDeviceInfo(nativeHit.info);
          onProgress?.(
            `Found Lumina at ${resolved} (${nativeHit.method === 'udp' ? 'UDP Broadcast' : nativeHit.method === 'subnet' ? 'LAN Scan' : 'Direct LAN'}).`
          );
          return {
            host: resolved,
            info: nativeHit.info,
            method: nativeHit.method || 'udp',
          };
        }
      } catch {
        // Continue to next stages
      }
    }

    // Stage 2: Parallel Priority Direct Probe (Android & Web)
    const dhcpHotRange: string[] = [];
    for (let i = 100; i <= 112; i++) {
      dhcpHotRange.push(`192.168.0.${i}`);
    }
    const priorityCandidates = Array.from(
      new Set([this.host, DEFAULT_ESP32_HOST, 'lumina.local', '192.168.4.1', ...dhcpHotRange])
    ).filter(Boolean);

    onProgress?.('Probing saved IP, lumina.local & local DHCP addresses...');
    const stage2Hit = await raceFirstHit(
      priorityCandidates.map(async (candidate) => {
        const info = await probeHost(candidate, 1800);
        if (!info) return null;
        const resolved = /^https?:\/\//i.test(candidate) ? candidate : info.ip || candidate;
        return { host: resolved, info };
      })
    );

    if (stage2Hit) {
      this.setHost(stage2Hit.host);
      this.absorbCloudMetadataFromInfo(stage2Hit.info);
      this.callbacks.onDeviceInfo(stage2Hit.info);
      onProgress?.(`Found Lumina at ${stage2Hit.host} on local Wi-Fi.`);
      return { host: stage2Hit.host, info: stage2Hit.info, method: 'direct' };
    }

    // Stage 3: Cloud-Assisted Live IP Lookup (auto-switches to Cloud if on another network)
    if (this.cloudConfig.cloudKey.trim()) {
      onProgress?.('Checking Cloud Relay for live ESP32 IP...');
      const cloudInfo = await this.queryInfoViaCloud(2500);
      if (cloudInfo && cloudInfo.ip) {
        onProgress?.(`ESP32 reported ${cloudInfo.ip} via Cloud — testing local LAN...`);
        const lanVerify = await probeHost(cloudInfo.ip, 1500);
        if (lanVerify) {
          const resolved = lanVerify.ip || cloudInfo.ip;
          this.setHost(resolved);
          this.absorbCloudMetadataFromInfo(lanVerify);
          this.callbacks.onDeviceInfo(lanVerify);
          onProgress?.(`Found Lumina at ${resolved} via Cloud IP lookup.`);
          return { host: resolved, info: lanVerify, method: 'cloud' };
        }

        // Reachable via Cloud Relay, but this device is on a different network (4G/5G/other router)
        this.setHost(cloudInfo.ip);
        this.absorbCloudMetadataFromInfo(cloudInfo);
        this.callbacks.onDeviceInfo(cloudInfo);
        onProgress?.(
          `Found Lumina on ${cloudInfo.ssid || 'home Wi-Fi'} (${cloudInfo.ip}) — switched to Cloud mode since this device is on a different network.`
        );
        return {
          host: cloudInfo.ip,
          info: cloudInfo,
          method: 'cloud',
          viaCloudFallback: true,
        };
      }
    }

    // Stage 4: Multi-Subnet Parallel Fallback Scan
    const ipMatch = this.host.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
    const prefixes = Array.from(
      new Set([...(ipMatch ? [ipMatch[1]] : []), '192.168.0', '192.168.1', '192.168.29'])
    );

    const batchSize = 20;
    for (let pIdx = 0; pIdx < prefixes.length; pIdx++) {
      const prefix = prefixes[pIdx];
      const allHosts: string[] = [];
      for (let i = 2; i <= 254; i++) {
        allHosts.push(`${prefix}.${i}`);
      }

      for (let offset = 0; offset < allHosts.length; offset += batchSize) {
        const batch = allHosts.slice(offset, offset + batchSize);
        const pct = Math.min(99, Math.round(((offset + batch.length) / allHosts.length) * 100));
        onProgress?.(`Scanning ${prefix}.x (${pct}%)...`);

        const results = await Promise.all(
          batch.map(async (ip) => ({ ip, info: await probeHost(ip, 950) }))
        );
        const hit = results.find((r) => r.info !== null);
        if (hit && hit.info) {
          const resolved = hit.info.ip || hit.ip;
          this.setHost(resolved);
          this.absorbCloudMetadataFromInfo(hit.info);
          this.callbacks.onDeviceInfo(hit.info);
          onProgress?.(`Found Lumina at ${resolved} via subnet scan.`);
          return { host: resolved, info: hit.info, method: 'subnet' };
        }
      }
    }

    onProgress?.('No ESP32 controller found. Check power, Wi-Fi, or try Bluetooth BLE.');
    return null;
  }

  // --------------------------------------------------------------------------
  // Bluetooth Low Energy (Native Capacitor + Web Bluetooth)
  // --------------------------------------------------------------------------

  public isBleSupported(): boolean {
    if (Capacitor.isNativePlatform()) return true;
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  private async connectBle(): Promise<boolean> {
    if (!this.isBleSupported()) {
      this.setStatus('error', 'Bluetooth BLE is not supported in this browser.');
      return false;
    }

    this.setStatus('connecting', `Scanning for ${BLE_DEVICE_NAME}...`);
    try {
      if (Capacitor.isNativePlatform()) {
        await BleClient.initialize({ androidNeverForLocation: true });
        const device = await BleClient.requestDevice({
          namePrefix: 'Lumina',
          optionalServices: [BLE_SERVICE_UUID],
        });
        await BleClient.connect(device.deviceId, () => {
          this.nativeBleDeviceId = null;
          if (this.mode === 'ble') {
            this.setStatus('disconnected', 'BLE device disconnected');
          }
        });
        this.nativeBleDeviceId = device.deviceId;

        await BleClient.startNotifications(
          device.deviceId,
          BLE_SERVICE_UUID,
          BLE_STATE_CHAR_UUID,
          (value) => this.handleBleNotification(value)
        );
        await this.readBleState();
        this.callbacks.onDeviceInfo({
          ...DEMO_DEVICE_INFO,
          name: device.name || BLE_DEVICE_NAME,
          ip: 'BLE Direct',
          ssid: 'Bluetooth GATT',
          rssi: -52,
        });
        this.setStatus('connected', `BLE · ${device.name || BLE_DEVICE_NAME}`);
        return true;
      }

      const bt = (navigator as unknown as { bluetooth: WebBluetoothApi }).bluetooth;
      const device = await bt.requestDevice({
        filters: [{ namePrefix: 'Lumina' }, { services: [BLE_SERVICE_UUID] }],
        optionalServices: [BLE_SERVICE_UUID],
      });

      if (!device.gatt) {
        throw new Error('GATT server unavailable');
      }

      device.addEventListener('gattserverdisconnected', () => {
        this.webBleCmdChar = null;
        this.webBleStateChar = null;
        if (this.mode === 'ble') {
          this.setStatus('disconnected', 'BLE device disconnected');
        }
      });

      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(BLE_SERVICE_UUID);
      const cmdChar = await service.getCharacteristic(BLE_CMD_CHAR_UUID);
      const stateChar = await service.getCharacteristic(BLE_STATE_CHAR_UUID);

      this.webBleDevice = device;
      this.webBleCmdChar = cmdChar;
      this.webBleStateChar = stateChar;

      stateChar.addEventListener('characteristicvaluechanged', (event: Event) => {
        const target = event.target as WebBleCharacteristic | null;
        if (target?.value) {
          this.handleBleNotification(target.value);
        }
      });
      await stateChar.startNotifications();
      await this.readBleState();

      this.callbacks.onDeviceInfo({
        ...DEMO_DEVICE_INFO,
        name: device.name || BLE_DEVICE_NAME,
        ip: 'BLE Direct',
        ssid: 'Bluetooth GATT',
        rssi: -52,
      });
      this.setStatus('connected', `BLE · ${device.name || BLE_DEVICE_NAME}`);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'BLE connection cancelled';
      this.setStatus('error', msg);
      return false;
    }
  }

  public async disconnectBle(): Promise<void> {
    if (this.nativeBleDeviceId) {
      const id = this.nativeBleDeviceId;
      this.nativeBleDeviceId = null;
      await BleClient.disconnect(id).catch(() => {});
    }
    if (this.webBleDevice?.gatt?.connected) {
      this.webBleDevice.gatt.disconnect();
    }
    this.webBleDevice = null;
    this.webBleCmdChar = null;
    this.webBleStateChar = null;
  }

  private async readBleState(): Promise<void> {
    if (Capacitor.isNativePlatform() && this.nativeBleDeviceId) {
      const val = await BleClient.read(
        this.nativeBleDeviceId,
        BLE_SERVICE_UUID,
        BLE_STATE_CHAR_UUID
      );
      this.handleBleNotification(val);
    } else if (this.webBleStateChar) {
      const val = await this.webBleStateChar.readValue();
      this.handleBleNotification(val);
    }
  }

  private handleBleNotification(dataView: DataView): void {
    try {
      const raw = this.textDecoder.decode(
        dataView.buffer.slice(dataView.byteOffset, dataView.byteOffset + dataView.byteLength)
      );
      const parsed = JSON.parse(raw) as Partial<LightingState>;
      if (parsed && typeof parsed === 'object') {
        this.callbacks.onStateSync(parsed);
      }
    } catch {
      // Ignore partial or malformed notification packets
    }
  }

  private enqueueBleJson(payload: object): Promise<void> {
    const serialized = `${JSON.stringify(payload)}\n`;
    const bytes = this.textEncoder.encode(serialized);
    const chunkSize = 18;

    this.bleWriteChain = this.bleWriteChain
      .then(async () => {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          const slice = bytes.slice(offset, offset + chunkSize);
          const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);

          if (Capacitor.isNativePlatform() && this.nativeBleDeviceId) {
            await BleClient.writeWithoutResponse(
              this.nativeBleDeviceId,
              BLE_SERVICE_UUID,
              BLE_CMD_CHAR_UUID,
              view
            );
          } else if (this.webBleCmdChar) {
            if (typeof this.webBleCmdChar.writeValueWithoutResponse === 'function') {
              await this.webBleCmdChar.writeValueWithoutResponse(slice);
            } else {
              await this.webBleCmdChar.writeValue(slice);
            }
          } else {
            return;
          }

          if (offset + chunkSize < bytes.length) {
            await new Promise((r) => window.setTimeout(r, 14));
          }
        }
      })
      .catch(() => {
        // Keep queue alive after transient BLE write failure
      });

    return this.bleWriteChain;
  }

  // --------------------------------------------------------------------------
  // v2.2 Arduino Uno + HC-05 Bluetooth Classic SPP & USB Serial Adapter
  // --------------------------------------------------------------------------

  private stopArduinoScriptRunner(): void {
    if (this.arduinoScriptTimer !== null) {
      window.clearTimeout(this.arduinoScriptTimer);
      this.arduinoScriptTimer = null;
    }
    this.callbacks.onScriptStepChange?.(null);
  }

  public isArduinoSerialSupported(kind: 'bt-classic' | 'usb-serial'): boolean {
    if (Capacitor.isNativePlatform()) {
      return kind === 'bt-classic';
    }
    if (this.getDesktopBridge()?.serialConnect) {
      return true;
    }
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  public async listArduinoDevices(kind: 'bt-classic' | 'usb-serial'): Promise<SerialDeviceItem[]> {
    // 1. Native Android Capacitor Bluetooth Classic SPP
    if (Capacitor.isNativePlatform()) {
      if (kind !== 'bt-classic') return [];
      const res = await BluetoothClassic.listPairedDevices();
      const rawList = Array.isArray(res?.devices) ? res.devices : [];
      const items: SerialDeviceItem[] = rawList.map((d) => ({
        id: d.address,
        name: d.name || 'Bluetooth Device',
        address: d.address,
        kind: 'bt-classic',
        baudRate: 9600,
      }));
      // Prioritize HC-05 / HC-06 / Lumina modules at the top
      return items.sort((a, b) => {
        const score = (n: string) => (/hc-05|hc-06|lumina|linvor/i.test(n) ? 0 : 1);
        return score(a.name) - score(b.name);
      });
    }

    // 2. Windows Desktop Electron COM Port Bridge
    const bridge = this.getDesktopBridge();
    if (bridge?.listSerialPorts) {
      const ports = await bridge.listSerialPorts();
      const normalized = (Array.isArray(ports) ? ports : []).map((p) => ({
        ...p,
        baudRate: kind === 'bt-classic' ? 9600 : p.baudRate || 115200,
      }));
      return normalized.sort((a, b) => {
        const aMatch = a.kind === kind ? 0 : 1;
        const bMatch = b.kind === kind ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.address.localeCompare(b.address, undefined, { numeric: true });
      });
    }

    // 3. Browser Web Serial API (Chrome / Edge)
    if (typeof navigator !== 'undefined' && 'serial' in navigator) {
      return [
        {
          id: `web-serial-${kind}`,
          name:
            kind === 'bt-classic'
              ? 'Choose HC-05 Bluetooth COM Port...'
              : 'Choose Arduino Uno USB Port...',
          address: 'WEB_SERIAL_PICKER',
          kind,
          baudRate: kind === 'bt-classic' ? 9600 : 115200,
        },
      ];
    }

    return [];
  }

  public async connectArduinoDevice(device?: SerialDeviceItem): Promise<boolean> {
    await this.disconnectArduino();

    const kind: 'bt-classic' | 'usb-serial' =
      this.mode === 'usb-serial' ? 'usb-serial' : 'bt-classic';
    const baudRate = kind === 'bt-classic' ? 9600 : device?.baudRate || 115200;

    // 1. Native Android Bluetooth Classic SPP
    if (Capacitor.isNativePlatform()) {
      if (kind !== 'bt-classic') {
        this.setStatus('error', 'Use HC-05 Bluetooth mode on Android.');
        return false;
      }
      let target = device;
      if (!target) {
        const list = await this.listArduinoDevices('bt-classic').catch(() => []);
        target = list.find((d) => /hc-05|hc-06|lumina/i.test(d.name)) || list[0];
      }
      if (!target) {
        this.setStatus(
          'error',
          'No paired HC-05 found. Pair HC-05 in Android Bluetooth settings (PIN 1234) first.'
        );
        return false;
      }

      this.setStatus('connecting', `Connecting to ${target.name} (${target.address})...`);
      try {
        this.capacitorBtDataHandle = await BluetoothClassic.addListener('serialData', (ev) => {
          if (ev?.line) this.handleArduinoRxLine(ev.line);
        });
        this.capacitorBtLostHandle = await BluetoothClassic.addListener('connectionLost', () => {
          this.arduinoConnected = false;
          this.arduinoBackend = null;
          this.stopArduinoScriptRunner();
          if (this.mode === 'bt-classic') {
            this.setStatus('disconnected', 'HC-05 Bluetooth link closed');
          }
        });

        const res = await BluetoothClassic.connect({ address: target.address });
        if (!res?.connected) {
          throw new Error(`Could not open SPP socket to ${target.name}`);
        }

        this.arduinoConnected = true;
        this.arduinoBackend = 'capacitor-bt';
        this.persistArduinoDevice({ ...target, kind: 'bt-classic', baudRate: 9600 });
        this.callbacks.onDeviceInfo({
          ...ARDUINO_DEMO_DEVICE_INFO,
          name: target.name || 'HC-05',
          ip: target.address,
          mdns: 'D6 · 9600 baud',
          ssid: 'Bluetooth Classic SPP',
          mac: target.address,
        });
        this.setStatus('connected', `HC-05 · ${target.name}`);
        window.setTimeout(() => {
          this.sendArduinoRawCommand('STATUS').catch(() => {});
        }, 300);
        return true;
      } catch (err) {
        await this.disconnectArduino();
        const msg = err instanceof Error ? err.message : 'HC-05 Bluetooth connection failed';
        this.setStatus('error', msg);
        return false;
      }
    }

    // 2. Electron Windows Serial Bridge
    const bridge = this.getDesktopBridge();
    if (bridge?.serialConnect) {
      let target = device;
      if (!target || target.address === 'WEB_SERIAL_PICKER') {
        const list = await this.listArduinoDevices(kind).catch(() => []);
        target = list.find((d) => d.kind === kind) || list[0];
      }
      if (!target) {
        this.setStatus(
          'error',
          kind === 'bt-classic'
            ? 'No Bluetooth COM port found. Pair HC-05 in Windows Bluetooth settings (PIN 1234), then click Refresh.'
            : 'No Arduino USB COM port found. Plug in Arduino Uno via USB and click Refresh.'
        );
        return false;
      }

      this.setStatus('connecting', `Opening ${target.address} @ ${baudRate} baud...`);
      this.electronSerialDataOff =
        bridge.onSerialData?.((line) => this.handleArduinoRxLine(line)) || null;
      this.electronSerialClosedOff =
        bridge.onSerialClosed?.(() => {
          this.arduinoConnected = false;
          this.arduinoBackend = null;
          this.stopArduinoScriptRunner();
          if (this.mode === 'bt-classic' || this.mode === 'usb-serial') {
            this.setStatus('disconnected', `${target!.address} closed`);
          }
        }) || null;

      const res = await bridge.serialConnect(target.address, baudRate);
      if (!res?.ok) {
        await this.disconnectArduino();
        this.setStatus('error', res?.error || `Failed to open ${target.address}`);
        return false;
      }

      this.arduinoConnected = true;
      this.arduinoBackend = 'electron-serial';
      this.persistArduinoDevice({ ...target, kind, baudRate });
      this.callbacks.onDeviceInfo({
        ...ARDUINO_DEMO_DEVICE_INFO,
        name: target.name || (kind === 'bt-classic' ? 'HC-05' : 'Arduino Uno'),
        ip: target.address,
        mdns: `D6 · ${baudRate} baud`,
        ssid: kind === 'bt-classic' ? 'Bluetooth COM' : 'USB Serial',
        mac: target.address,
      });
      this.setStatus(
        'connected',
        `${kind === 'bt-classic' ? 'HC-05' : 'USB'} · ${target.address}`
      );

      // Arduino Uno resets on USB DTR open (~1.6s bootloader); HC-05 responds quickly
      window.setTimeout(
        () => {
          this.sendArduinoRawCommand('STATUS').catch(() => {});
        },
        kind === 'usb-serial' ? 1650 : 350
      );
      return true;
    }

    // 3. Browser Web Serial API (Chrome / Edge)
    if (typeof navigator !== 'undefined' && 'serial' in navigator) {
      this.setStatus('connecting', 'Select Arduino / HC-05 serial port...');
      try {
        const serialApi = (navigator as unknown as { serial: WebSerialApi }).serial;
        const port = await serialApi.requestPort();
        await port.open({ baudRate });
        this.webSerialPort = port;
        this.webSerialWriter = port.writable ? port.writable.getWriter() : null;
        this.webSerialReader = port.readable ? port.readable.getReader() : null;
        this.webSerialRxBuf = '';
        this.arduinoConnected = true;
        this.arduinoBackend = 'web-serial';

        const chosen: SerialDeviceItem = {
          id: `web-serial-${kind}`,
          name: kind === 'bt-classic' ? 'HC-05 (Web Serial)' : 'Arduino Uno (Web Serial)',
          address: `Web Serial @ ${baudRate}`,
          kind,
          baudRate,
        };
        this.persistArduinoDevice(chosen);
        this.callbacks.onDeviceInfo({
          ...ARDUINO_DEMO_DEVICE_INFO,
          name: chosen.name,
          ip: chosen.address,
          mdns: `D6 · ${baudRate} baud`,
          ssid: kind === 'bt-classic' ? 'Web Serial BT' : 'Web Serial USB',
        });
        this.setStatus('connected', chosen.name);

        // Background read loop
        this.pumpWebSerialReader();
        window.setTimeout(
          () => {
            this.sendArduinoRawCommand('STATUS').catch(() => {});
          },
          kind === 'usb-serial' ? 1650 : 350
        );
        return true;
      } catch (err) {
        await this.disconnectArduino();
        const msg = err instanceof Error ? err.message : 'Web Serial connection cancelled';
        this.setStatus('error', msg);
        return false;
      }
    }

    this.setStatus(
      'error',
      'Bluetooth Classic / Serial requires the Android app, Windows Desktop app, or Chrome/Edge.'
    );
    return false;
  }

  private pumpWebSerialReader(): void {
    const reader = this.webSerialReader;
    if (!reader) return;
    (async () => {
      try {
        while (this.arduinoConnected && this.webSerialReader === reader) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            this.webSerialRxBuf += this.textDecoder.decode(value, { stream: true });
            while (true) {
              const nl = this.webSerialRxBuf.indexOf('\n');
              if (nl < 0) break;
              const line = this.webSerialRxBuf.slice(0, nl).replace(/\r$/, '').trim();
              this.webSerialRxBuf = this.webSerialRxBuf.slice(nl + 1);
              if (line) this.handleArduinoRxLine(line);
            }
          }
        }
      } catch {
        // Port closed
      }
    })();
  }

  public async disconnectArduino(): Promise<void> {
    this.stopArduinoScriptRunner();
    this.arduinoConnected = false;
    const prevBackend = this.arduinoBackend;
    this.arduinoBackend = null;

    if (this.capacitorBtDataHandle) {
      await this.capacitorBtDataHandle.remove().catch(() => {});
      this.capacitorBtDataHandle = null;
    }
    if (this.capacitorBtLostHandle) {
      await this.capacitorBtLostHandle.remove().catch(() => {});
      this.capacitorBtLostHandle = null;
    }
    if (prevBackend === 'capacitor-bt' && Capacitor.isNativePlatform()) {
      await BluetoothClassic.disconnect().catch(() => {});
    }

    if (this.electronSerialDataOff) {
      this.electronSerialDataOff();
      this.electronSerialDataOff = null;
    }
    if (this.electronSerialClosedOff) {
      this.electronSerialClosedOff();
      this.electronSerialClosedOff = null;
    }
    if (prevBackend === 'electron-serial') {
      await this.getDesktopBridge()?.serialDisconnect?.().catch(() => {});
    }

    if (this.webSerialReader) {
      await this.webSerialReader.cancel().catch(() => {});
      try {
        this.webSerialReader.releaseLock();
      } catch {
        // ignore
      }
      this.webSerialReader = null;
    }
    if (this.webSerialWriter) {
      try {
        this.webSerialWriter.releaseLock();
      } catch {
        // ignore
      }
      this.webSerialWriter = null;
    }
    if (this.webSerialPort) {
      await this.webSerialPort.close().catch(() => {});
      this.webSerialPort = null;
    }
  }

  private handleArduinoRxLine(rawLine: string): void {
    const line = rawLine.trim();
    if (!line) return;

    if (line.startsWith('PONG,')) {
      const parts = line.split(',');
      const maxLeds = Number(parts[2]) || 350;
      this.callbacks.onDeviceInfo({
        ...ARDUINO_DEMO_DEVICE_INFO,
        name: this.selectedArduinoDevice?.name || parts[1] || 'Lumina-Uno',
        ip: this.selectedArduinoDevice?.address || 'Serial',
        mdns: `D6 · ${this.selectedArduinoDevice?.baudRate || 9600} baud`,
        ssid: this.mode === 'usb-serial' ? 'USB Serial' : 'Bluetooth SPP',
        maxLeds,
      });
      return;
    }

    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const parsed = JSON.parse(line) as Partial<LightingState> & {
          device?: string;
          firmware?: string;
          maxLeds?: number;
        };
        if (parsed && typeof parsed === 'object') {
          if (this.pendingState === null && this.throttleTimer === null) {
            const syncPatch: Partial<LightingState> = {};
            if (typeof parsed.on === 'boolean') syncPatch.on = parsed.on;
            if (typeof parsed.brightness === 'number') syncPatch.brightness = parsed.brightness;
            if (typeof parsed.r === 'number') syncPatch.r = parsed.r;
            if (typeof parsed.g === 'number') syncPatch.g = parsed.g;
            if (typeof parsed.b === 'number') syncPatch.b = parsed.b;
            if (typeof parsed.effect === 'string') syncPatch.effect = parsed.effect;
            if (typeof parsed.speed === 'number') syncPatch.speed = parsed.speed;
            if (typeof parsed.intensity === 'number') syncPatch.intensity = parsed.intensity;
            if (typeof parsed.numLeds === 'number') syncPatch.numLeds = parsed.numLeds;
            if (parsed.rgbOrder === 'GRB' || parsed.rgbOrder === 'RGB') {
              syncPatch.rgbOrder = parsed.rgbOrder;
            }
            if (typeof parsed.maxMa === 'number') syncPatch.maxMa = parsed.maxMa;
            this.callbacks.onStateSync(syncPatch);
          }

          this.callbacks.onDeviceInfo({
            ...ARDUINO_DEMO_DEVICE_INFO,
            name: this.selectedArduinoDevice?.name || 'Lumina Uno',
            device: parsed.device || 'Arduino-Uno-HC05',
            ip: this.selectedArduinoDevice?.address || 'Serial',
            mdns: `D6 · ${this.selectedArduinoDevice?.baudRate || 9600} baud`,
            ssid: this.mode === 'usb-serial' ? 'USB Serial' : 'Bluetooth SPP',
            mac: this.selectedArduinoDevice?.address || 'HC-05',
            maxLeds: parsed.maxLeds || 350,
            firmware: parsed.firmware || '1.0.0',
          });
        }
      } catch {
        // ignore partial/corrupted serial JSON
      }
    }
  }

  public sendArduinoRawCommand(cmd: string, spacingMs = 20): Promise<void> {
    const clean = cmd.replace(/\r?\n/g, '').trim();
    if (!clean || !this.arduinoConnected) return Promise.resolve();

    this.arduinoWriteChain = this.arduinoWriteChain
      .then(async () => {
        if (!this.arduinoConnected) return;
        if (this.arduinoBackend === 'capacitor-bt') {
          await BluetoothClassic.write({ data: `${clean}\n` });
        } else if (this.arduinoBackend === 'electron-serial') {
          await this.getDesktopBridge()?.serialWrite?.(clean);
        } else if (this.arduinoBackend === 'web-serial' && this.webSerialWriter) {
          await this.webSerialWriter.write(this.textEncoder.encode(`${clean}\n`));
        }
        if (spacingMs > 0) {
          await new Promise((r) => window.setTimeout(r, spacingMs));
        }
      })
      .catch(() => {
        // Keep queue healthy
      });

    return this.arduinoWriteChain;
  }

  public async pingArduino(): Promise<void> {
    if (!this.arduinoConnected) return;
    await this.sendArduinoRawCommand('PING', 30);
    await this.sendArduinoRawCommand('STATUS', 20);
  }

  public async resetArduinoAllWhite(): Promise<void> {
    this.stopArduinoScriptRunner();
    const patch: Partial<LightingState> = {
      on: true,
      r: 255,
      g: 255,
      b: 255,
      effect: 'solid',
      numLeds: 350,
      brightness: 220,
      activeScript: '',
    };
    this.callbacks.onStateSync(patch);
    if (this.mode === 'demo' || !this.arduinoConnected) return;
    await this.sendArduinoRawCommand('N,350', 30);
    await this.sendArduinoRawCommand('W', 30);
    await this.sendArduinoRawCommand('B,220', 20);
  }

  private translatePayloadToArduinoCommands(payload: StateUpdatePayload): string[] {
    const cmds: string[] = [];
    if (payload.numLeds !== undefined) {
      cmds.push(`N,${Math.min(350, Math.max(1, Math.round(payload.numLeds)))}`);
    }
    if (payload.rgbOrder !== undefined) {
      cmds.push(`O,${payload.rgbOrder}`);
    }
    if (payload.maxMa !== undefined) {
      cmds.push(`M,${Math.round(payload.maxMa)}`);
    }
    if (payload.speed !== undefined) {
      cmds.push(`S,${Math.round(payload.speed)}`);
    }
    if (payload.intensity !== undefined) {
      cmds.push(`I,${Math.round(payload.intensity)}`);
    }
    // Emit color BEFORE effect because `C,r,g,b` switches Uno effect to solid!
    if (payload.r !== undefined && payload.g !== undefined && payload.b !== undefined) {
      cmds.push(
        `C,${Math.round(payload.r)},${Math.round(payload.g)},${Math.round(payload.b)}`
      );
    }
    if (payload.effect !== undefined) {
      cmds.push(`E,${payload.effect}`);
    }
    if (payload.brightness !== undefined) {
      cmds.push(`B,${Math.round(payload.brightness)}`);
    }
    if (payload.on !== undefined) {
      // Emit P,0 last so B/C/E never accidentally power it back on
      if (payload.on === false) {
        cmds.push('P,0');
      } else if (
        payload.r === undefined &&
        payload.effect === undefined &&
        payload.brightness === undefined
      ) {
        cmds.push('P,1');
      }
    }
    return cmds;
  }

  // --------------------------------------------------------------------------
  // Unified Lighting Commands (Throttled + Immediate)
  // --------------------------------------------------------------------------

  public sendStateUpdate(payload: StateUpdatePayload, immediate = false): void {
    if (!payload.keepScript) {
      this.stopArduinoScriptRunner();
    }
    if (this.mode === 'demo') return;

    this.pendingState = { ...(this.pendingState || {}), ...payload };

    if (immediate) {
      if (this.throttleTimer !== null) {
        window.clearTimeout(this.throttleTimer);
        this.throttleTimer = null;
      }
      this.flushStateUpdate();
      return;
    }

    const now = performance.now();
    const elapsed = now - this.lastSendAt;
    const throttleMs =
      this.mode === 'bt-classic' || this.mode === 'usb-serial'
        ? 90
        : this.mode === 'cloud'
          ? 75
          : 60;

    if (elapsed >= throttleMs && this.throttleTimer === null) {
      this.flushStateUpdate();
    } else if (this.throttleTimer === null) {
      this.throttleTimer = window.setTimeout(() => {
        this.throttleTimer = null;
        this.flushStateUpdate();
      }, Math.max(10, throttleMs - elapsed));
    }
  }

  private flushStateUpdate(): void {
    const payload = this.pendingState;
    if (!payload) return;
    this.pendingState = null;
    this.lastSendAt = performance.now();

    if (this.mode === 'wifi') {
      fetchJsonWithTimeout<LightingState>(
        `${buildBaseUrl(this.host)}/api/state`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        3000
      )
        .then((updated) => {
          if (
            updated &&
            typeof updated === 'object' &&
            this.pendingState === null &&
            this.throttleTimer === null
          ) {
            this.callbacks.onStateSync(updated);
          }
        })
        .catch(() => {
          // Keep optimistic UI responsive during transient Wi-Fi jitter
        });
    } else if (this.mode === 'cloud') {
      this.publishCloudCommand(payload);
    } else if (this.mode === 'ble') {
      this.enqueueBleJson(payload);
    } else if (this.mode === 'bt-classic' || this.mode === 'usb-serial') {
      const cmds = this.translatePayloadToArduinoCommands(payload);
      for (const cmd of cmds) {
        this.sendArduinoRawCommand(cmd, 18);
      }
    }
  }

  public async sendSegments(segments: LedSegment[]): Promise<void> {
    this.stopArduinoScriptRunner();
    if (this.mode === 'demo') return;
    const cleanSegments = segments.map(({ start, end, r, g, b }) => ({ start, end, r, g, b }));

    if (this.mode === 'wifi') {
      const updated = await fetchJsonWithTimeout<LightingState>(
        `${buildBaseUrl(this.host)}/api/segments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ segments: cleanSegments }),
        },
        3500
      );
      if (updated && typeof updated === 'object') {
        this.callbacks.onStateSync(updated);
      }
    } else if (this.mode === 'cloud') {
      if (!this.publishCloudCommand({ cmd: 'segments', segments: cleanSegments })) {
        throw new Error('Cloud Relay not connected');
      }
    } else if (this.mode === 'ble') {
      await this.enqueueBleJson({ cmd: 'segments', segments: cleanSegments });
    } else if (this.mode === 'bt-classic' || this.mode === 'usb-serial') {
      if (!this.arduinoConnected) {
        throw new Error('Arduino not connected');
      }
      await this.sendArduinoRawCommand('ZCLR', 35);
      const capped = cleanSegments.slice(0, 6);
      for (let i = 0; i < capped.length; i++) {
        const s = capped[i];
        await this.sendArduinoRawCommand(
          `Z,${i},${Math.min(349, Math.max(0, s.start))},${Math.min(349, Math.max(0, s.end))},${Math.round(s.r)},${Math.round(s.g)},${Math.round(s.b)}`,
          35
        );
      }
      await this.sendArduinoRawCommand('ZA', 25);
    }
  }

  public async runScript(script: AutomationScript): Promise<void> {
    this.stopArduinoScriptRunner();
    if (this.mode === 'demo') return;

    const payload = {
      name: script.name,
      loop: script.loop,
      steps: script.steps.slice(0, 12).map((s) => ({
        durationMs: s.durationMs,
        on: s.on,
        effect: s.effect,
        brightness: s.brightness,
        speed: s.speed,
        r: s.r,
        g: s.g,
        b: s.b,
      })),
    };

    if (this.mode === 'wifi') {
      const updated = await fetchJsonWithTimeout<LightingState>(
        `${buildBaseUrl(this.host)}/api/script`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        4000
      );
      if (updated && typeof updated === 'object') {
        this.callbacks.onStateSync(updated);
      }
    } else if (this.mode === 'cloud') {
      if (!this.publishCloudCommand({ cmd: 'script', ...payload })) {
        throw new Error('Cloud Relay not connected');
      }
    } else if (this.mode === 'ble') {
      await this.enqueueBleJson({ cmd: 'script', ...payload });
    } else if (this.mode === 'bt-classic' || this.mode === 'usb-serial') {
      if (!this.arduinoConnected) {
        throw new Error('Arduino not connected');
      }
      const steps = script.steps;
      if (steps.length === 0) return;

      const executeStep = (stepIdx: number) => {
        if (!this.arduinoConnected) {
          this.stopArduinoScriptRunner();
          return;
        }
        const step = steps[stepIdx];
        if (!step) return;
        this.callbacks.onScriptStepChange?.(stepIdx);
        this.callbacks.onStateSync({
          on: step.on,
          effect: step.effect,
          brightness: step.brightness,
          speed: step.speed,
          r: step.r,
          g: step.g,
          b: step.b,
          activeScript: script.name,
        });

        const cmds = this.translatePayloadToArduinoCommands({
          on: step.on,
          r: step.r,
          g: step.g,
          b: step.b,
          effect: step.effect,
          brightness: step.brightness,
          speed: step.speed,
          keepScript: true,
        });
        for (const cmd of cmds) {
          this.sendArduinoRawCommand(cmd, 25);
        }

        this.arduinoScriptTimer = window.setTimeout(() => {
          const nextIdx = stepIdx + 1;
          if (nextIdx < steps.length) {
            executeStep(nextIdx);
          } else if (script.loop) {
            executeStep(0);
          } else {
            this.stopArduinoScriptRunner();
            this.callbacks.onStateSync({ activeScript: '' });
          }
        }, Math.max(500, step.durationMs));
      };

      executeStep(0);
    }
  }

  public async stopScript(): Promise<void> {
    this.stopArduinoScriptRunner();
    if (this.mode === 'demo') return;

    if (this.mode === 'wifi') {
      const updated = await fetchJsonWithTimeout<LightingState>(
        `${buildBaseUrl(this.host)}/api/script`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stop: true }),
        },
        3000
      );
      if (updated && typeof updated === 'object') {
        this.callbacks.onStateSync(updated);
      }
    } else if (this.mode === 'cloud') {
      this.publishCloudCommand({ cmd: 'script', stop: true });
    } else if (this.mode === 'ble') {
      await this.enqueueBleJson({ cmd: 'script', stop: true });
    }
  }

  public async updateWifiCredentials(
    creds: WifiCredentialsPayload
  ): Promise<{ ok: boolean; message: string }> {
    if (this.mode === 'demo') {
      return {
        ok: true,
        message: `Demo mode: would store "${creds.ssid}" to ESP32 NVS and reconnect.`,
      };
    }

    if (this.mode === 'wifi') {
      await fetchJsonWithTimeout(
        `${buildBaseUrl(this.host)}/api/wifi`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(creds),
        },
        4500
      );
      return {
        ok: true,
        message: `Credentials for "${creds.ssid}" saved to ESP32 NVS. Reconnecting...`,
      };
    }

    if (this.mode === 'cloud') {
      const sent = this.publishCloudCommand({
        cmd: 'wifi',
        ssid: creds.ssid,
        password: creds.password,
      });
      if (!sent) {
        return { ok: false, message: 'Cloud Relay is not connected.' };
      }
      return {
        ok: true,
        message: `Sent Wi-Fi "${creds.ssid}" via Cloud Relay. ESP32 is reconnecting.`,
      };
    }

    if (this.mode === 'ble') {
      await this.enqueueBleJson({ cmd: 'wifi', ssid: creds.ssid, password: creds.password });
      return {
        ok: true,
        message: `Wi-Fi "${creds.ssid}" provisioned via BLE. ESP32 is joining network.`,
      };
    }

    return { ok: false, message: 'Not connected.' };
  }

  public static createDefaultState(): LightingState {
    return {
      ...DEFAULT_LIGHTING_STATE,
      segments: DEFAULT_LIGHTING_STATE.segments.map((s) => ({ ...s })),
    };
  }
}
