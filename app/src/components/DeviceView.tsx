import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Activity,
  Bluetooth,
  Check,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  Lock,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  Signal,
  Sliders,
  Sparkles,
  Unlock,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import {
  BLE_DEVICE_NAME,
  BLE_SERVICE_UUID,
  type ConnectionMode,
  type ConnectionStatus,
  type DeviceInfo,
  type HardwareMode,
  type LightingState,
  type RemoteCloudConfig,
  type RemotePairingPayload,
  type RgbOrder,
  type SerialDeviceItem,
  type StateUpdatePayload,
  type WifiCredentialsPayload,
  type WifiNetworkItem,
} from '../types/lighting';
import { clamp } from '../utils/color';
import type { DiscoverResult } from '../services/transport';
import { encodeLuminaPairingQr, type ParsedQrResult } from '../utils/wifiQr';
import { QrScannerModal } from './QrScannerModal';

interface DeviceViewProps {
  hardwareMode: HardwareMode;
  mode: ConnectionMode;
  status: ConnectionStatus;
  statusMessage: string;
  host: string;
  deviceInfo: DeviceInfo | null;
  cloudConfig: RemoteCloudConfig;
  cloudDeviceOnline: boolean;
  selectedArduinoDevice: SerialDeviceItem | null;
  state: LightingState;
  bleSupported: boolean;
  onHardwareModeChange: (hw: HardwareMode) => void;
  onModeChange: (mode: ConnectionMode) => void;
  onConnect: (explicitHost?: string) => Promise<void>;
  onDiscoverWifi: (onProgress: (msg: string) => void) => Promise<DiscoverResult | null>;
  onDisconnectBle: () => Promise<void>;
  onDisconnectCloud: () => void;
  onListArduinoDevices: (kind: 'bt-classic' | 'usb-serial') => Promise<SerialDeviceItem[]>;
  onConnectArduinoDevice: (device?: SerialDeviceItem) => Promise<void>;
  onDisconnectArduino: () => Promise<void>;
  onPingArduino: () => Promise<void>;
  onResetArduinoWhite: () => Promise<void>;
  onStateChange: (patch: StateUpdatePayload, immediate?: boolean) => void;
  onUpdateWifiCreds: (creds: WifiCredentialsPayload) => Promise<{ ok: boolean; message: string }>;
  onScanWifiNetworks: () => Promise<WifiNetworkItem[]>;
  onUpdateRemoteConfig: (
    cfg: Partial<RemoteCloudConfig>
  ) => Promise<{ ok: boolean; config: RemoteCloudConfig; message: string }>;
  onPairFromRemoteQr: (payload: RemotePairingPayload) => Promise<void>;
}

type WifiTab = 'qr' | 'scan' | 'manual';

export const DeviceView: React.FC<DeviceViewProps> = ({
  hardwareMode,
  mode,
  status,
  statusMessage,
  host,
  deviceInfo,
  cloudConfig,
  cloudDeviceOnline,
  selectedArduinoDevice,
  state,
  bleSupported,
  onHardwareModeChange,
  onModeChange,
  onConnect,
  onDiscoverWifi,
  onDisconnectBle,
  onDisconnectCloud,
  onListArduinoDevices,
  onConnectArduinoDevice,
  onDisconnectArduino,
  onPingArduino,
  onResetArduinoWhite,
  onStateChange,
  onUpdateWifiCreds,
  onScanWifiNetworks,
  onUpdateRemoteConfig,
  onPairFromRemoteQr,
}) => {
  const [hostInput, setHostInput] = useState(host);
  const [scanning, setScanning] = useState(false);
  const [scanText, setScanText] = useState('');
  const [scanSuccess, setScanSuccess] = useState(false);

  // Arduino Bluetooth Classic / COM port list
  const [arduinoDevices, setArduinoDevices] = useState<SerialDeviceItem[]>([]);
  const [arduinoScanning, setArduinoScanning] = useState(false);
  const [arduinoScanNote, setArduinoScanNote] = useState('');

  // Add / Switch Wi-Fi panel state (ESP32)
  const [wifiTab, setWifiTab] = useState<WifiTab>('qr');
  const [wifiSsid, setWifiSsid] = useState(deviceInfo?.ssid || 'TP-LINK_994E');
  const [wifiPass, setWifiPass] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [wifiSaving, setWifiSaving] = useState(false);
  const [wifiFeedback, setWifiFeedback] = useState<string | null>(null);

  // Nearby Wi-Fi scan state
  const [nearbyNetworks, setNearbyNetworks] = useState<WifiNetworkItem[]>([]);
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const [nearbyError, setNearbyError] = useState<string | null>(null);

  // Cloud Relay settings form state
  const [remoteDraft, setRemoteDraft] = useState<RemoteCloudConfig>(cloudConfig);
  const [remoteSaving, setRemoteSaving] = useState(false);
  const [remoteFeedback, setRemoteFeedback] = useState<string | null>(null);
  const [showAdvancedCloud, setShowAdvancedCloud] = useState(false);

  // QR Scanner modal state
  const [scannerConfig, setScannerConfig] = useState<{
    open: boolean;
    kind: 'wifi' | 'lumina-remote' | 'any';
    title: string;
    subtitle: string;
  }>({
    open: false,
    kind: 'any',
    title: 'Scan QR Code',
    subtitle: '',
  });

  // Pairing QR display modal state
  const [pairingQrOpen, setPairingQrOpen] = useState(false);
  const [pairingQrDataUrl, setPairingQrDataUrl] = useState<string>('');
  const [pairingQrText, setPairingQrText] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState(false);

  useEffect(() => {
    setHostInput(host);
  }, [host]);

  useEffect(() => {
    setRemoteDraft(cloudConfig);
  }, [cloudConfig]);

  useEffect(() => {
    if (
      deviceInfo?.ssid &&
      deviceInfo.ssid !== 'Bluetooth GATT' &&
      deviceInfo.ssid !== 'Bluetooth SPP' &&
      deviceInfo.ssid !== 'Bluetooth Classic SPP' &&
      deviceInfo.ssid !== 'USB Serial'
    ) {
      setWifiSsid((prev) => prev || deviceInfo.ssid);
    }
  }, [deviceInfo?.ssid]);

  const refreshArduinoDevices = useCallback(
    async (kind: 'bt-classic' | 'usb-serial') => {
      setArduinoScanning(true);
      setArduinoScanNote('');
      try {
        const list = await onListArduinoDevices(kind);
        setArduinoDevices(list);
        if (list.length === 0) {
          setArduinoScanNote(
            kind === 'bt-classic'
              ? 'No paired HC-05 / Bluetooth COM devices detected yet.'
              : 'No Arduino USB COM ports detected.'
          );
        }
      } catch (err) {
        setArduinoScanNote(
          err instanceof Error ? err.message : 'Could not enumerate serial / Bluetooth devices.'
        );
      } finally {
        setArduinoScanning(false);
      }
    },
    [onListArduinoDevices]
  );

  // Auto-populate paired HC-05 / COM ports when switching into Arduino mode
  useEffect(() => {
    if (hardwareMode === 'arduino' && (mode === 'bt-classic' || mode === 'usb-serial')) {
      refreshArduinoDevices(mode);
    }
  }, [hardwareMode, mode, refreshArduinoDevices]);

  const handleDiscover = async () => {
    setScanning(true);
    setScanSuccess(false);
    setScanText('Starting multi-layer ESP32 discovery...');
    try {
      const found = await onDiscoverWifi((msg) => setScanText(msg));
      if (found) {
        setScanSuccess(true);
        if (found.viaCloudFallback) {
          setScanText(
            `Found Lumina on ${found.info.ssid || 'home Wi-Fi'} (${found.host}) — switched to Cloud mode since this device is on a different network.`
          );
        } else {
          setScanText(`Connected to Lumina at ${found.host}.`);
        }
      }
    } finally {
      setScanning(false);
    }
  };

  const handleScanNearbyWifi = async () => {
    setNearbyLoading(true);
    setNearbyError(null);
    try {
      const list = await onScanWifiNetworks();
      setNearbyNetworks(list);
      if (list.length === 0) {
        setNearbyError('No 2.4 GHz networks returned. Ensure ESP32 is reachable over Wi-Fi.');
      }
    } catch (err) {
      setNearbyError(
        err instanceof Error
          ? `Scan failed (${err.message}). Connect over local Wi-Fi to scan nearby SSIDs.`
          : 'Could not scan nearby Wi-Fi networks.'
      );
    } finally {
      setNearbyLoading(false);
    }
  };

  const handleWifiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wifiSsid.trim()) return;
    setWifiSaving(true);
    setWifiFeedback(null);
    try {
      const res = await onUpdateWifiCreds({ ssid: wifiSsid.trim(), password: wifiPass });
      setWifiFeedback(res.message);
      if (res.ok) setWifiPass('');
    } catch (err) {
      setWifiFeedback(err instanceof Error ? err.message : 'Failed to update Wi-Fi credentials.');
    } finally {
      setWifiSaving(false);
    }
  };

  const handleSaveRemoteConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setRemoteSaving(true);
    setRemoteFeedback(null);
    try {
      const res = await onUpdateRemoteConfig(remoteDraft);
      setRemoteFeedback(res.message);
    } catch (err) {
      setRemoteFeedback(err instanceof Error ? err.message : 'Failed to save Cloud Relay config.');
    } finally {
      setRemoteSaving(false);
    }
  };

  const handleToggleCloudEnabled = async () => {
    const nextEnabled = !remoteDraft.enabled;
    const nextDraft = { ...remoteDraft, enabled: nextEnabled };
    setRemoteDraft(nextDraft);
    setRemoteSaving(true);
    setRemoteFeedback(null);
    try {
      const res = await onUpdateRemoteConfig(nextDraft);
      setRemoteFeedback(res.message);
    } catch (err) {
      setRemoteFeedback(err instanceof Error ? err.message : 'Failed to toggle Cloud Relay.');
    } finally {
      setRemoteSaving(false);
    }
  };

  const handleShowPairingQr = async () => {
    const key = (remoteDraft.cloudKey || deviceInfo?.cloudKey || '').trim();
    if (!key) {
      setRemoteFeedback('No Cloud Key available yet. Connect over Wi-Fi once to sync your ESP32 key.');
      return;
    }
    const qrPayload = encodeLuminaPairingQr({
      cloudKey: key,
      wssUrl: remoteDraft.wssUrl || 'wss://broker.emqx.io:8084/mqtt',
      broker: remoteDraft.broker || 'broker.emqx.io',
      port: remoteDraft.port || 1883,
      ip: deviceInfo?.ip && deviceInfo.ip !== 'BLE Direct' ? deviceInfo.ip : undefined,
      username: remoteDraft.username || undefined,
      password: remoteDraft.password || undefined,
    });
    setPairingQrText(qrPayload);
    try {
      const dataUrl = await QRCode.toDataURL(qrPayload, {
        width: 240,
        margin: 1,
        color: { dark: '#0B0C0E', light: '#FFFFFF' },
      });
      setPairingQrDataUrl(dataUrl);
      setPairingQrOpen(true);
    } catch {
      setRemoteFeedback('Could not generate Pairing QR image.');
    }
  };

  const handleQrConfirm = async (parsed: ParsedQrResult) => {
    if (parsed.kind === 'wifi') {
      setWifiSsid(parsed.ssid);
      setWifiPass(parsed.password);
      setWifiTab('manual');
      setWifiSaving(true);
      setWifiFeedback(null);
      try {
        const res = await onUpdateWifiCreds({ ssid: parsed.ssid, password: parsed.password });
        setWifiFeedback(res.message);
        if (res.ok) setWifiPass('');
      } catch (err) {
        setWifiFeedback(
          err instanceof Error
            ? `QR loaded for "${parsed.ssid}", but sending failed: ${err.message}`
            : `QR loaded for "${parsed.ssid}". Connect via Wi-Fi, BLE, or Cloud and tap Update.`
        );
      } finally {
        setWifiSaving(false);
      }
      return;
    }

    if (parsed.kind === 'lumina-remote') {
      await onPairFromRemoteQr(parsed.payload);
      setRemoteFeedback(`Paired Cloud Key ${parsed.payload.cloudKey}`);
      return;
    }

    if (parsed.kind === 'url') {
      setHostInput(parsed.url);
      onModeChange('wifi');
      await onConnect(parsed.url);
    }
  };

  const handleCopyPairingCode = async () => {
    try {
      await navigator.clipboard.writeText(pairingQrText);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      // ignore
    }
  };

  const espCloudLive = mode === 'cloud' ? cloudDeviceOnline : Boolean(deviceInfo?.cloudConnected);
  const maxLeds = hardwareMode === 'arduino' ? 350 : deviceInfo?.maxLeds || 400;
  const ledPresets = hardwareMode === 'arduino' ? [100, 200, 300, 350] : [100, 200, 250, 300, 400];
  const powerPresets = hardwareMode === 'arduino' ? [2500, 4000, 5000] : [2500, 4500, 6000];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Prominent Controller Hardware Profile Switcher */}
      <div className="hardware-switcher" role="radiogroup" aria-label="Controller Hardware Profile">
        <button
          type="button"
          className={`hardware-card ${hardwareMode === 'esp32' ? 'active' : ''}`}
          onClick={() => onHardwareModeChange('esp32')}
          aria-pressed={hardwareMode === 'esp32'}
        >
          <div className="hardware-icon">
            <Wifi size={18} />
          </div>
          <div className="hardware-meta">
            <div className="hardware-title">
              ESP32 Controller
              {hardwareMode === 'esp32' && <span className="rail-badge">ACTIVE</span>}
            </div>
            <div className="hardware-sub">Wi-Fi · Cloud Relay · BLE · up to 400 LEDs</div>
          </div>
        </button>

        <button
          type="button"
          className={`hardware-card ${hardwareMode === 'arduino' ? 'active' : ''}`}
          onClick={() => onHardwareModeChange('arduino')}
          aria-pressed={hardwareMode === 'arduino'}
        >
          <div className="hardware-icon">
            <Bluetooth size={18} />
          </div>
          <div className="hardware-meta">
            <div className="hardware-title">
              Arduino + HC-05
              {hardwareMode === 'arduino' && <span className="rail-badge">ACTIVE</span>}
            </div>
            <div className="hardware-sub">Bluetooth Classic SPP · USB Serial · up to 350 LEDs</div>
          </div>
        </button>
      </div>

      {/* ====================================================================
          ARDUINO UNO + HC-05 BLUETOOTH MODE
         ==================================================================== */}
      {hardwareMode === 'arduino' ? (
        <div className="device-grid">
          {/* Left Column: HC-05 Bluetooth / USB Serial Connection + Telemetry */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title">Arduino Connection</h2>
                  <p className="card-subtitle">
                    Control Arduino Uno via HC-05 Bluetooth (9600) or USB Serial (115200)
                  </p>
                </div>
                <span className="status-pill" style={{ cursor: 'default' }}>
                  <span className={`status-dot ${status}`} />
                  {status}
                </span>
              </div>

              <div className="segmented-control segmented-control-3" role="tablist">
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'bt-classic' ? 'active' : ''}`}
                  onClick={() => onModeChange('bt-classic')}
                >
                  <Bluetooth size={14} /> HC-05 Bluetooth
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'usb-serial' ? 'active' : ''}`}
                  onClick={() => onModeChange('usb-serial')}
                >
                  <Usb size={14} /> Arduino USB
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'demo' ? 'active' : ''}`}
                  onClick={() => onModeChange('demo')}
                >
                  <Radio size={14} /> Demo
                </button>
              </div>

              {(mode === 'bt-classic' || mode === 'usb-serial') && (
                <>
                  <div
                    style={{
                      padding: '11px 13px',
                      borderRadius: 12,
                      background: 'var(--bg-surface-2)',
                      border: '1px solid var(--border-hairline)',
                      fontSize: 12,
                      color: 'var(--text-secondary)',
                      lineHeight: 1.5,
                    }}
                  >
                    {mode === 'bt-classic' ? (
                      <>
                        Pair <strong>HC-05</strong> in phone/Windows Bluetooth settings first using PIN{' '}
                        <span className="mono" style={{ color: 'var(--text-primary)' }}>
                          1234
                        </span>{' '}
                        or{' '}
                        <span className="mono" style={{ color: 'var(--text-primary)' }}>
                          0000
                        </span>
                        , then tap <strong>Refresh &amp; Connect</strong> below (9600 baud).
                      </>
                    ) : (
                      <>
                        Connect your <strong>Arduino Uno</strong> via USB cable, then tap{' '}
                        <strong>Refresh</strong> and select its COM port (115200 baud).
                      </>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => refreshArduinoDevices(mode)}
                      disabled={arduinoScanning}
                    >
                      <RefreshCw size={14} />{' '}
                      {arduinoScanning
                        ? 'Scanning...'
                        : mode === 'bt-classic'
                          ? 'Scan Paired HC-05 / COM Ports'
                          : 'Scan USB COM Ports'}
                    </button>

                    {status === 'connected' && (
                      <>
                        <button type="button" className="btn" onClick={onPingArduino}>
                          <Activity size={14} /> Ping / Sync
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={onDisconnectArduino}
                        >
                          Disconnect
                        </button>
                      </>
                    )}
                  </div>

                  <div className="serial-device-list">
                    {arduinoDevices.map((dev) => {
                      const isSelected =
                        status === 'connected' &&
                        selectedArduinoDevice?.address === dev.address;
                      return (
                        <div
                          key={`${dev.id}-${dev.address}`}
                          className={`serial-device-row ${isSelected ? 'active' : ''}`}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                fontWeight: 600,
                                fontSize: 13,
                                color: 'var(--text-primary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {dev.name}
                            </div>
                            <div
                              className="mono"
                              style={{
                                fontSize: 11.5,
                                color: 'var(--text-secondary)',
                                marginTop: 2,
                              }}
                            >
                              {dev.address} · {mode === 'bt-classic' ? '9600' : dev.baudRate || 115200}{' '}
                              baud
                            </div>
                          </div>

                          <button
                            type="button"
                            className={`btn btn-sm ${isSelected ? '' : 'btn-primary'}`}
                            disabled={status === 'connecting'}
                            onClick={() => onConnectArduinoDevice(dev)}
                          >
                            {isSelected ? 'Reconnect' : 'Connect'}
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {(arduinoScanNote || statusMessage) && (
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {arduinoScanNote || statusMessage}
                    </span>
                  )}
                </>
              )}

              {mode === 'demo' && (
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Running in local Arduino preview (350 WS2812B LEDs on pin D6). Switch to{' '}
                  <strong>HC-05 Bluetooth</strong> or <strong>Arduino USB</strong> to connect live hardware.
                </p>
              )}
            </div>

            {/* Arduino Hardware Telemetry Card */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Cpu size={15} /> Arduino Telemetry
                </h2>
                <span className="strip-chip mono">v{deviceInfo?.firmware || '1.0.0'}</span>
              </div>

              <div className="telemetry-grid">
                <div className="telemetry-cell">
                  <div className="telemetry-key">Controller</div>
                  <div className="telemetry-val mono">
                    {deviceInfo?.device || 'Arduino-Uno-HC05'}
                  </div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Port / Address</div>
                  <div className="telemetry-val mono">
                    {selectedArduinoDevice?.address || deviceInfo?.ip || 'Not linked'}
                  </div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Link Mode</div>
                  <div className="telemetry-val mono">
                    {mode === 'usb-serial'
                      ? 'USB Serial (115200)'
                      : mode === 'bt-classic'
                        ? 'HC-05 SPP (9600)'
                        : 'Demo Preview'}
                  </div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Data Pin / Limit</div>
                  <div className="telemetry-val mono">
                    D{deviceInfo?.gpio ?? 6} · Max {maxLeds} LEDs
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Quick Reset All 350 White + Strip Hardware Config */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Sparkles size={15} /> Quick Strip Calibration
                  </h2>
                  <p className="card-subtitle">
                    Restore all 350 WS2812B bulbs to clean solid white with 4000 mA safety cap
                  </p>
                </div>
              </div>
              <button type="button" className="btn btn-primary" onClick={onResetArduinoWhite}>
                <Sparkles size={15} /> Reset All 350 White
              </button>
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                Color Wheel, 12 Effects, Zones (up to 6 on Uno), Voice Commands, and Automation
                Scripts all stream over HC-05 Bluetooth or USB automatically.
              </span>
            </div>

            {/* WS2812B Hardware Config (Arduino 1..350) */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Sliders size={15} /> WS2812B Hardware Config
                  </h2>
                  <p className="card-subtitle">Live settings streamed to Arduino Uno (pin D6)</p>
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-label-row">
                  <span>LED Bulb Count</span>
                  <span className="slider-value mono">{clamp(state.numLeds, 1, maxLeds)} LEDs</span>
                </div>
                <div className="chip-row">
                  {ledPresets.map((count) => (
                    <button
                      key={count}
                      type="button"
                      className={`choice-chip mono ${state.numLeds === count ? 'active' : ''}`}
                      onClick={() => onStateChange({ numLeds: count }, true)}
                    >
                      {count} LEDs
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={1}
                  max={maxLeds}
                  value={clamp(state.numLeds, 1, maxLeds)}
                  className="lumina-range"
                  style={{ marginTop: 4 }}
                  aria-label={`Custom LED count from 1 to ${maxLeds}`}
                  onChange={(e) =>
                    onStateChange({ numLeds: clamp(Number(e.target.value), 1, maxLeds) }, false)
                  }
                  onPointerUp={(e) =>
                    onStateChange(
                      {
                        numLeds: clamp(Number((e.target as HTMLInputElement).value), 1, maxLeds),
                      },
                      true
                    )
                  }
                />
                <div
                  className="slider-label-row mono"
                  style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}
                >
                  <span>1</span>
                  <span>Max {maxLeds} WS2812B (Uno RAM limit)</span>
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-label-row">
                  <span>Strip Byte Order</span>
                  <span className="slider-value mono">NEO_{state.rgbOrder}</span>
                </div>
                <div className="chip-row">
                  {(['GRB', 'RGB'] as RgbOrder[]).map((order) => (
                    <button
                      key={order}
                      type="button"
                      className={`choice-chip mono ${state.rgbOrder === order ? 'active' : ''}`}
                      onClick={() => onStateChange({ rgbOrder: order }, true)}
                    >
                      {order} {order === 'GRB' ? '(WS2812B Std)' : ''}
                    </button>
                  ))}
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-label-row">
                  <span>Current Limiter (5V Supply)</span>
                  <span className="slider-value mono">{state.maxMa} mA</span>
                </div>
                <div className="chip-row">
                  {powerPresets.map((ma) => (
                    <button
                      key={ma}
                      type="button"
                      className={`choice-chip mono ${state.maxMa === ma ? 'active' : ''}`}
                      onClick={() => onStateChange({ maxMa: ma }, true)}
                    >
                      {(ma / 1000).toFixed(1)}A ({ma} mA)
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={500}
                  max={10000}
                  step={100}
                  value={state.maxMa}
                  className="lumina-range"
                  style={{ marginTop: 4 }}
                  aria-label="Maximum current in milliamps"
                  onChange={(e) => onStateChange({ maxMa: Number(e.target.value) }, false)}
                  onPointerUp={(e) =>
                    onStateChange({ maxMa: Number((e.target as HTMLInputElement).value) }, true)
                  }
                />
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ==================================================================
           ESP32 MODE (Wi-Fi / Cloud Relay / BLE / QR Provisioning / 400 LEDs)
           ================================================================== */
        <div className="device-grid">
          {/* Left Column: Transport, Cloud Relay & Telemetry */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            {/* Connection Mode Switcher */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title">Controller Transport</h2>
                  <p className="card-subtitle">Local Wi-Fi / HTTPS, Anywhere Cloud Relay, or BLE</p>
                </div>
                <span className="status-pill" style={{ cursor: 'default' }}>
                  <span className={`status-dot ${status}`} />
                  {status}
                </span>
              </div>

              <div className="segmented-control" role="tablist">
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'wifi' ? 'active' : ''}`}
                  onClick={() => onModeChange('wifi')}
                >
                  <Wifi size={14} /> Wi-Fi
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'cloud' ? 'active' : ''}`}
                  onClick={() => onModeChange('cloud')}
                >
                  <Globe size={14} /> Cloud
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'ble' ? 'active' : ''}`}
                  onClick={() => onModeChange('ble')}
                >
                  <Bluetooth size={14} /> BLE
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${mode === 'demo' ? 'active' : ''}`}
                  onClick={() => onModeChange('demo')}
                >
                  <Radio size={14} /> Demo
                </button>
              </div>

              {mode === 'wifi' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="field-group">
                    <label className="field-label">
                      ESP32 IP, mDNS, Tailscale IP, or HTTPS Tunnel URL
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="text"
                        className="text-input mono"
                        value={hostInput}
                        onChange={(e) => setHostInput(e.target.value)}
                        placeholder="192.168.0.104, lumina.local, or https://..."
                      />
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ height: 40 }}
                        onClick={() => onConnect(hostInput)}
                        disabled={status === 'connecting'}
                      >
                        <RefreshCw size={14} /> Connect
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={handleDiscover}
                        disabled={scanning}
                      >
                        <Search size={14} /> {scanning ? 'Scanning Subnet...' : 'Auto-Find ESP32'}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setScannerConfig({
                            open: true,
                            kind: 'any',
                            title: 'Scan Device / Pairing QR',
                            subtitle: 'Scan a Lumina Remote QR, device URL, or Wi-Fi QR code',
                          })
                        }
                        title="Scan QR code"
                      >
                        <QrCode size={14} /> Scan QR
                      </button>
                    </div>
                    <span
                      style={{
                        fontSize: 12,
                        color: scanSuccess ? 'var(--semantic-ok)' : 'var(--text-secondary)',
                      }}
                    >
                      {scanText || statusMessage}
                    </span>
                  </div>
                </div>
              )}

              {mode === 'cloud' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'var(--bg-surface-2)',
                      border: '1px solid var(--border-hairline)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                        Control From Anywhere (WSS MQTT)
                      </span>
                      <span className="strip-chip mono" style={{ fontSize: 11 }}>
                        <span
                          className={`status-dot ${cloudDeviceOnline ? 'connected' : status === 'connected' ? 'connecting' : 'disconnected'}`}
                          style={{ width: 6, height: 6 }}
                        />
                        {cloudDeviceOnline ? 'ESP32 Online' : 'ESP32 Offline'}
                      </span>
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      Key: {cloudConfig.cloudKey || 'Not paired yet — connect on Wi-Fi or scan Pairing QR'}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      Relay: {cloudConfig.wssUrl}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => onConnect()}
                      disabled={status === 'connecting' || !cloudConfig.cloudKey.trim()}
                    >
                      <Globe size={14} /> {status === 'connected' ? 'Reconnect Cloud' : 'Connect Anywhere'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setScannerConfig({
                          open: true,
                          kind: 'lumina-remote',
                          title: 'Scan Lumina Pairing QR',
                          subtitle: 'Scan the Pairing QR from another paired device to link Cloud control',
                        })
                      }
                    >
                      <QrCode size={14} /> Scan Pairing QR
                    </button>
                    {status === 'connected' && (
                      <button type="button" className="btn btn-danger" onClick={onDisconnectCloud}>
                        Disconnect
                      </button>
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: 12,
                      color: scanSuccess ? 'var(--semantic-ok)' : 'var(--text-secondary)',
                    }}
                  >
                    {scanSuccess && scanText ? scanText : statusMessage}
                  </span>
                </div>
              )}

              {mode === 'ble' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'var(--bg-surface-2)',
                      border: '1px solid var(--border-hairline)',
                      fontSize: 12.5,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Target peripheral:{' '}
                    <span className="mono" style={{ color: 'var(--text-primary)' }}>
                      {BLE_DEVICE_NAME}
                    </span>
                    <div
                      className="mono"
                      style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4 }}
                    >
                      Service: {BLE_SERVICE_UUID}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => onConnect()}
                      disabled={!bleSupported || status === 'connecting'}
                    >
                      <Bluetooth size={14} />{' '}
                      {status === 'connected' ? 'Reconnect BLE' : 'Pair & Connect BLE'}
                    </button>
                    {status === 'connected' && (
                      <button type="button" className="btn btn-danger" onClick={onDisconnectBle}>
                        Disconnect
                      </button>
                    )}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {!bleSupported
                      ? 'Web Bluetooth is unavailable in this browser. Use Android app, Electron, or Chrome.'
                      : statusMessage}
                  </span>
                </div>
              )}

              {mode === 'demo' && (
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Running in local studio preview with simulated ESP32-D0WDQ6 telemetry and script playback.
                  Switch to <strong>Wi-Fi</strong>, <strong>Cloud</strong>, or <strong>BLE</strong> above to control live hardware.
                </p>
              )}
            </div>

            {/* Control From Anywhere (Cloud Relay Config & Pairing QR) */}
            <form
              className="card"
              onSubmit={handleSaveRemoteConfig}
              style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Globe size={15} /> Control From Anywhere
                  </h2>
                  <p className="card-subtitle">
                    Encrypted MQTT over WSS relay — works on 4G/5G anywhere
                  </p>
                </div>
                <span className="strip-chip mono" style={{ fontSize: 11 }}>
                  <span
                    className={`status-dot ${espCloudLive ? 'connected' : 'disconnected'}`}
                    style={{ width: 6, height: 6 }}
                  />
                  {espCloudLive ? 'Online via Cloud' : 'Offline'}
                </span>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${remoteDraft.enabled ? 'btn-primary' : ''}`}
                  onClick={handleToggleCloudEnabled}
                  disabled={remoteSaving}
                >
                  {remoteDraft.enabled ? 'Cloud Relay: Enabled' : 'Cloud Relay: Disabled'}
                </button>
                <button type="button" className="btn btn-sm" onClick={handleShowPairingQr}>
                  <QrCode size={14} /> Show Pairing QR
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setScannerConfig({
                      open: true,
                      kind: 'lumina-remote',
                      title: 'Scan Pairing QR',
                      subtitle: 'Import Cloud Key & WSS Relay from another Lumina device',
                    })
                  }
                >
                  <QrCode size={14} /> Scan Pairing QR
                </button>
              </div>

              <div className="field-group">
                <label className="field-label">Private Cloud Key</label>
                <input
                  type="text"
                  className="text-input mono"
                  value={remoteDraft.cloudKey}
                  onChange={(e) => setRemoteDraft({ ...remoteDraft, cloudKey: e.target.value })}
                  placeholder="Auto-synced from ESP32 on Wi-Fi"
                />
              </div>

              <div className="field-group">
                <label className="field-label">App WebSocket URL (WSS)</label>
                <input
                  type="text"
                  className="text-input mono"
                  value={remoteDraft.wssUrl}
                  onChange={(e) => setRemoteDraft({ ...remoteDraft, wssUrl: e.target.value })}
                  placeholder="wss://broker.emqx.io:8084/mqtt"
                />
              </div>

              <button
                type="button"
                className="btn btn-sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => setShowAdvancedCloud((v) => !v)}
              >
                {showAdvancedCloud ? 'Hide Custom Broker Settings' : 'Custom MQTT Broker & Auth'}
              </button>

              {showAdvancedCloud && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: 10 }}>
                  <div className="field-group">
                    <label className="field-label">ESP32 MQTT Broker Host</label>
                    <input
                      type="text"
                      className="text-input mono"
                      value={remoteDraft.broker}
                      onChange={(e) => setRemoteDraft({ ...remoteDraft, broker: e.target.value })}
                      placeholder="broker.emqx.io"
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">TCP Port</label>
                    <input
                      type="number"
                      className="text-input mono"
                      value={remoteDraft.port}
                      onChange={(e) =>
                        setRemoteDraft({ ...remoteDraft, port: Number(e.target.value) || 1883 })
                      }
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">Username (optional)</label>
                    <input
                      type="text"
                      className="text-input"
                      value={remoteDraft.username}
                      onChange={(e) => setRemoteDraft({ ...remoteDraft, username: e.target.value })}
                      placeholder="Leave blank for public broker"
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">Password</label>
                    <input
                      type="password"
                      className="text-input"
                      value={remoteDraft.password}
                      onChange={(e) => setRemoteDraft({ ...remoteDraft, password: e.target.value })}
                      placeholder="Optional"
                    />
                  </div>
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <button type="submit" className="btn btn-primary" disabled={remoteSaving}>
                  {remoteSaving ? 'Saving...' : 'Save Cloud Relay'}
                </button>
                {remoteFeedback && (
                  <span style={{ fontSize: 12, color: 'var(--semantic-ok)' }}>{remoteFeedback}</span>
                )}
              </div>
            </form>

            {/* Live Telemetry Card */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Cpu size={15} /> Controller Telemetry
                </h2>
                <span className="strip-chip mono">v{deviceInfo?.firmware || '2.1.0'}</span>
              </div>

              <div className="telemetry-grid">
                <div className="telemetry-cell">
                  <div className="telemetry-key">MCU / Board</div>
                  <div className="telemetry-val mono">{deviceInfo?.device || 'ESP32-D0WDQ6'}</div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">IP Address</div>
                  <div className="telemetry-val mono">{deviceInfo?.ip || host}</div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Wi-Fi SSID</div>
                  <div className="telemetry-val mono">{deviceInfo?.ssid || '—'}</div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Signal (RSSI)</div>
                  <div className="telemetry-val mono">
                    {deviceInfo ? `${deviceInfo.rssi} dBm` : '—'}
                  </div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">MAC Address</div>
                  <div className="telemetry-val mono">{deviceInfo?.mac || '—'}</div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Data Pin / mDNS</div>
                  <div className="telemetry-val mono">
                    GPIO {deviceInfo?.gpio ?? 16} · {deviceInfo?.mdns || 'lumina.local'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Add/Switch Wi-Fi (QR / Scan / Manual) + Hardware Strip Config */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            {/* Add / Switch Wi-Fi Card */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Wifi size={15} /> Add / Switch ESP32 Wi-Fi
                  </h2>
                  <p className="card-subtitle">
                    Scan a router/phone Wi-Fi QR, pick nearby 2.4 GHz SSID, or type manually
                  </p>
                </div>
              </div>

              <div className="segmented-control segmented-control-3" role="tablist">
                <button
                  type="button"
                  className={`segmented-btn ${wifiTab === 'qr' ? 'active' : ''}`}
                  onClick={() => setWifiTab('qr')}
                >
                  <QrCode size={13} /> Wi-Fi QR
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${wifiTab === 'scan' ? 'active' : ''}`}
                  onClick={() => {
                    setWifiTab('scan');
                    if (nearbyNetworks.length === 0 && !nearbyLoading) {
                      handleScanNearbyWifi();
                    }
                  }}
                >
                  <Signal size={13} /> Nearby
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${wifiTab === 'manual' ? 'active' : ''}`}
                  onClick={() => setWifiTab('manual')}
                >
                  <Wifi size={13} /> Manual
                </button>
              </div>

              {wifiTab === 'qr' && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                    padding: 14,
                    borderRadius: 14,
                    background: 'var(--bg-surface-2)',
                    border: '1px solid var(--border-hairline)',
                  }}
                >
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    Open your phone&apos;s Wi-Fi settings → <strong>Share QR</strong> (or photograph
                    your router&apos;s label). Lumina decodes{' '}
                    <span className="mono">WIFI:T:WPA;S:...;P:...;;</span> and provisions the ESP32
                    over <strong>Wi-Fi, BLE, or Cloud</strong> in one tap.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      setScannerConfig({
                        open: true,
                        kind: 'wifi',
                        title: 'Scan Wi-Fi QR Code',
                        subtitle: 'Point camera at a Wi-Fi Share QR or upload a screenshot',
                      })
                    }
                  >
                    <QrCode size={15} /> Scan Wi-Fi QR (Camera or Image)
                  </button>
                </div>
              )}

              {wifiTab === 'scan' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      2.4 GHz networks detected by ESP32
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleScanNearbyWifi}
                      disabled={nearbyLoading}
                    >
                      <RefreshCw size={13} /> {nearbyLoading ? 'Scanning...' : 'Rescan'}
                    </button>
                  </div>

                  {nearbyError && (
                    <div style={{ fontSize: 12, color: 'var(--semantic-warn)' }}>{nearbyError}</div>
                  )}

                  <div className="wifi-network-list">
                    {nearbyNetworks.map((net) => (
                      <button
                        key={`${net.ssid}-${net.channel}`}
                        type="button"
                        className="wifi-network-row"
                        onClick={() => {
                          setWifiSsid(net.ssid);
                          setWifiPass('');
                          setWifiTab('manual');
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                          {net.secure ? <Lock size={14} /> : <Unlock size={14} />}
                          <span
                            style={{
                              fontWeight: 600,
                              fontSize: 13,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {net.ssid}
                          </span>
                        </div>
                        <span
                          className="mono"
                          style={{ fontSize: 11.5, color: 'var(--text-secondary)', flexShrink: 0 }}
                        >
                          CH {net.channel} · {net.rssi} dBm
                        </span>
                      </button>
                    ))}
                    {!nearbyLoading && nearbyNetworks.length === 0 && !nearbyError && (
                      <div
                        style={{ fontSize: 12, color: 'var(--text-tertiary)', padding: '8px 2px' }}
                      >
                        Tap Rescan to list nearby 2.4 GHz Wi-Fi networks.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {wifiTab === 'manual' && (
                <form
                  onSubmit={handleWifiSubmit}
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  <div className="field-group">
                    <label className="field-label">Network SSID (2.4 GHz)</label>
                    <input
                      type="text"
                      className="text-input"
                      value={wifiSsid}
                      onChange={(e) => setWifiSsid(e.target.value)}
                      placeholder="TP-LINK_994E"
                      required
                    />
                  </div>

                  <div className="field-group">
                    <label className="field-label">Wi-Fi Password</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type={showPass ? 'text' : 'password'}
                        className="text-input"
                        style={{ paddingRight: 42 }}
                        value={wifiPass}
                        onChange={(e) => setWifiPass(e.target.value)}
                        placeholder="Enter network password (leave blank if open)"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((v) => !v)}
                        aria-label={showPass ? 'Hide password' : 'Show password'}
                        style={{
                          position: 'absolute',
                          right: 6,
                          top: 3,
                          width: 34,
                          height: 34,
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                          display: 'grid',
                          placeItems: 'center',
                        }}
                      >
                        {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </div>

                  <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    Works over active <strong>Wi-Fi</strong>, <strong>Bluetooth BLE</strong> (even
                    when ESP32 is offline), or <strong>Cloud Relay</strong>.
                  </div>

                  <button type="submit" className="btn btn-primary" disabled={wifiSaving}>
                    <Wifi size={14} /> {wifiSaving ? 'Sending to ESP32...' : 'Connect ESP32 to Wi-Fi'}
                  </button>
                </form>
              )}

              {wifiFeedback && (
                <div style={{ fontSize: 12, color: 'var(--semantic-ok)' }}>{wifiFeedback}</div>
              )}
            </div>

            {/* LED Strip Hardware Config (ESP32 1..400) */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Sliders size={15} /> WS2812B Hardware Config
                  </h2>
                  <p className="card-subtitle">Live NVS settings synced straight to ESP32</p>
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-label-row">
                  <span>LED Bulb Count</span>
                  <span className="slider-value mono">{state.numLeds} LEDs</span>
                </div>
                <div className="chip-row">
                  {ledPresets.map((count) => (
                    <button
                      key={count}
                      type="button"
                      className={`choice-chip mono ${state.numLeds === count ? 'active' : ''}`}
                      onClick={() => onStateChange({ numLeds: count }, true)}
                    >
                      {count} LEDs
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={1}
                  max={maxLeds}
                  value={clamp(state.numLeds, 1, maxLeds)}
                  className="lumina-range"
                  style={{ marginTop: 4 }}
                  aria-label={`Custom LED count from 1 to ${maxLeds}`}
                  onChange={(e) =>
                    onStateChange({ numLeds: clamp(Number(e.target.value), 1, maxLeds) }, false)
                  }
                  onPointerUp={(e) =>
                    onStateChange(
                      {
                        numLeds: clamp(Number((e.target as HTMLInputElement).value), 1, maxLeds),
                      },
                      true
                    )
                  }
                />
                <div
                  className="slider-label-row mono"
                  style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}
                >
                  <span>1</span>
                  <span>Max {maxLeds} WS2812B</span>
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-label-row">
                  <span>Strip Byte Order</span>
                  <span className="slider-value mono">NEO_{state.rgbOrder}</span>
                </div>
                <div className="chip-row">
                  {(['GRB', 'RGB'] as RgbOrder[]).map((order) => (
                    <button
                      key={order}
                      type="button"
                      className={`choice-chip mono ${state.rgbOrder === order ? 'active' : ''}`}
                      onClick={() => onStateChange({ rgbOrder: order }, true)}
                    >
                      {order} {order === 'GRB' ? '(WS2812B Std)' : ''}
                    </button>
                  ))}
                </div>
              </div>

              <div className="slider-block">
                <div className="slider-label-row">
                  <span>Current Limiter (5V Supply)</span>
                  <span className="slider-value mono">{state.maxMa} mA</span>
                </div>
                <div className="chip-row">
                  {powerPresets.map((ma) => (
                    <button
                      key={ma}
                      type="button"
                      className={`choice-chip mono ${state.maxMa === ma ? 'active' : ''}`}
                      onClick={() => onStateChange({ maxMa: ma }, true)}
                    >
                      {(ma / 1000).toFixed(1)}A ({ma} mA)
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={500}
                  max={10000}
                  step={100}
                  value={state.maxMa}
                  className="lumina-range"
                  style={{ marginTop: 4 }}
                  aria-label="Maximum current in milliamps"
                  onChange={(e) => onStateChange({ maxMa: Number(e.target.value) }, false)}
                  onPointerUp={(e) =>
                    onStateChange({ maxMa: Number((e.target as HTMLInputElement).value) }, true)
                  }
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Camera / Screenshot QR Scanner Modal */}
      <QrScannerModal
        open={scannerConfig.open}
        expectedKind={scannerConfig.kind}
        title={scannerConfig.title}
        subtitle={scannerConfig.subtitle}
        onClose={() => setScannerConfig((prev) => ({ ...prev, open: false }))}
        onConfirm={handleQrConfirm}
      />

      {/* Scannable Remote Pairing QR Modal */}
      {pairingQrOpen && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPairingQrOpen(false);
          }}
        >
          <div className="modal-panel" style={{ maxWidth: 420 }}>
            <div className="card-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="card-title">Lumina Remote Pairing QR</h3>
                <p className="card-subtitle">
                  Scan on any phone or laptop to control your lights from anywhere
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => setPairingQrOpen(false)}
                aria-label="Close pairing QR modal"
              >
                <X size={16} />
              </button>
            </div>

            <div className="qr-display-frame">
              {pairingQrDataUrl && (
                <div className="qr-image-plate">
                  <img
                    src={pairingQrDataUrl}
                    alt="Lumina Remote Pairing QR Code"
                    width={220}
                    height={220}
                    style={{ display: 'block' }}
                  />
                </div>
              )}
              <div style={{ textAlign: 'center' }}>
                <div className="mono" style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                  {remoteDraft.cloudKey}
                </div>
                <div
                  className="mono"
                  style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 3 }}
                >
                  {remoteDraft.wssUrl}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <button type="button" className="btn" onClick={handleCopyPairingCode}>
                {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey ? 'Copied Code' : 'Copy Pairing Code'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setPairingQrOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
