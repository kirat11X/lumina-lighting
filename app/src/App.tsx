import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bluetooth,
  Cpu,
  Globe,
  Layers,
  Mic,
  PlayCircle,
  Power,
  Radio,
  SlidersHorizontal,
  Square,
  Usb,
  Wifi,
} from 'lucide-react';
import {
  type AutomationScript,
  type ConnectionMode,
  type ConnectionStatus,
  type DeviceInfo,
  type HardwareMode,
  type LedSegment,
  type LightingState,
  type NavTab,
  type RemoteCloudConfig,
  type RemotePairingPayload,
  type SerialDeviceItem,
  type StateUpdatePayload,
  type WifiCredentialsPayload,
} from './types/lighting';
import {
  DEFAULT_CLOUD_CONFIG,
  DEFAULT_ESP32_HOST,
  LuminaTransport,
  type DiscoverResult,
} from './services/transport';
import { loadScripts, saveScripts } from './engine/scripts';
import type { VoiceParseResult } from './engine/voiceParser';
import { estimateCurrentMa, getAmbientColor } from './utils/color';
import { StripVisualizer } from './components/StripVisualizer';
import { ColorWheel } from './components/ColorWheel';
import { EffectsPanel } from './components/EffectsPanel';
import { ZonesView } from './components/ZonesView';
import { AutomationsView } from './components/AutomationsView';
import { DeviceView } from './components/DeviceView';
import { VoiceAssistant } from './components/VoiceAssistant';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ size?: number }> }> = [
  { id: 'control', label: 'Control', icon: SlidersHorizontal },
  { id: 'zones', label: 'Zones', icon: Layers },
  { id: 'scripts', label: 'Scripts', icon: PlayCircle },
  { id: 'device', label: 'Device', icon: Cpu },
];

const TAB_HEADINGS: Record<NavTab, { title: string; subtitle: string }> = {
  control: {
    title: 'Lighting Studio',
    subtitle: 'Chromatic tone, luminance & real-time WS2812B engines',
  },
  zones: {
    title: 'Strip Zones',
    subtitle: 'Independent architectural color distribution across your LEDs',
  },
  scripts: {
    title: 'Automation Scripts',
    subtitle: 'Autonomous multi-step routines executed on the ESP32',
  },
  device: {
    title: 'Controller & Hardware',
    subtitle: 'Switch between ESP32 (Wi-Fi / Cloud / BLE) and Arduino Uno + HC-05 Bluetooth',
  },
};

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('control');
  const [state, setState] = useState<LightingState>(() => LuminaTransport.createDefaultState());
  const [scripts, setScripts] = useState<AutomationScript[]>(() => loadScripts());
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo | null>(null);
  const [hardwareMode, setHardwareMode] = useState<HardwareMode>('esp32');
  const [mode, setMode] = useState<ConnectionMode>('wifi');
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [statusMessage, setStatusMessage] = useState<string>('Initializing...');
  const [host, setHost] = useState<string>(DEFAULT_ESP32_HOST);
  const [cloudConfig, setCloudConfig] = useState<RemoteCloudConfig>(DEFAULT_CLOUD_CONFIG);
  const [cloudDeviceOnline, setCloudDeviceOnline] = useState<boolean>(false);
  const [selectedArduinoDevice, setSelectedArduinoDevice] = useState<SerialDeviceItem | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [activeStepIndex, setActiveStepIndex] = useState<number | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const demoScriptTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3200);
  }, []);

  const transportRef = useRef<LuminaTransport | null>(null);
  if (!transportRef.current) {
    transportRef.current = new LuminaTransport({
      onStateSync: (incoming) => {
        setState((prev) => ({
          ...prev,
          ...incoming,
          segments: incoming.segments ?? prev.segments,
        }));
      },
      onDeviceInfo: (info) => {
        setDeviceInfo(info);
      },
      onStatusChange: (nextStatus, msg) => {
        setStatus(nextStatus);
        if (msg) setStatusMessage(msg);
      },
      onCloudConfigSync: (cfg) => {
        setCloudConfig(cfg);
      },
      onCloudOnlineChange: (online) => {
        setCloudDeviceOnline(online);
      },
      onScriptStepChange: (stepIdx) => {
        setActiveStepIndex(stepIdx);
      },
    });
  }

  // Initialize connection on mount
  useEffect(() => {
    const t = transportRef.current!;
    const initHw = t.getHardwareMode();
    const initMode = t.getMode();
    setHardwareMode(initHw);
    setMode(initMode);
    setHost(t.getHost());
    setCloudConfig(t.getCloudConfig());
    setCloudDeviceOnline(t.isCloudDeviceOnline());
    setSelectedArduinoDevice(t.getSelectedArduinoDevice());

    // Auto-connect ESP32 Wi-Fi / Cloud / Demo on boot; for Arduino wait for user or saved link
    if (initHw === 'esp32' || initMode === 'demo') {
      t.connect().then((ok) => {
        if (ok) {
          setHost(t.getHost());
          setCloudConfig(t.getCloudConfig());
        }
      });
    } else {
      setStatus('disconnected');
      setStatusMessage('Select paired HC-05 or USB COM port in Device tab to connect');
    }

    return () => {
      if (demoScriptTimerRef.current !== null) {
        window.clearTimeout(demoScriptTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Poll Wi-Fi state every 6s when connected so autonomous ESP32 scripts sync back to UI
  useEffect(() => {
    if (mode !== 'wifi' || status !== 'connected') return;
    const id = window.setInterval(() => {
      transportRef.current?.refreshState();
    }, 6000);
    return () => window.clearInterval(id);
  }, [mode, status]);

  const stopDemoScriptRunner = useCallback(() => {
    if (demoScriptTimerRef.current !== null) {
      window.clearTimeout(demoScriptTimerRef.current);
      demoScriptTimerRef.current = null;
    }
    setActiveStepIndex(null);
  }, []);

  // Reactive ambient wash CSS variables
  const ambient = useMemo(() => getAmbientColor(state), [state]);
  const power = useMemo(() => estimateCurrentMa(state), [state]);

  const shellStyle = useMemo(
    () =>
      ({
        '--ambient-r': String(ambient.r),
        '--ambient-g': String(ambient.g),
        '--ambient-b': String(ambient.b),
        '--ambient-a': String(ambient.alpha),
      }) as React.CSSProperties,
    [ambient]
  );

  // Unified state mutation handler
  const handleStateChange = useCallback(
    (patch: StateUpdatePayload, immediate = false) => {
      if (!patch.keepScript) {
        stopDemoScriptRunner();
      }
      setState((prev) => ({
        ...prev,
        ...patch,
        activeScript: patch.keepScript ? prev.activeScript : patch.activeScript ?? '',
      }));
      transportRef.current?.sendStateUpdate(patch, immediate);
    },
    [stopDemoScriptRunner]
  );

  const handleTogglePower = useCallback(() => {
    handleStateChange({ on: !state.on }, true);
  }, [handleStateChange, state.on]);

  const handleApplySegments = useCallback(
    async (segments: LedSegment[]) => {
      stopDemoScriptRunner();
      setState((prev) => ({
        ...prev,
        on: true,
        effect: 'segments',
        activeScript: '',
        segments,
      }));
      try {
        await transportRef.current?.sendSegments(segments);
        showToast(`Applied ${segments.length} zones to LED strip.`);
      } catch {
        showToast('Zones updated locally (check ESP32 connection).');
      }
    },
    [showToast, stopDemoScriptRunner]
  );

  const handleStopScript = useCallback(async () => {
    stopDemoScriptRunner();
    setState((prev) => ({ ...prev, activeScript: '' }));
    try {
      await transportRef.current?.stopScript();
      showToast('Automation script stopped.');
    } catch {
      showToast('Stopped script.');
    }
  }, [showToast, stopDemoScriptRunner]);

  const handleRunScript = useCallback(
    async (script: AutomationScript) => {
      if (script.steps.length === 0) return;
      stopDemoScriptRunner();

      const first = script.steps[0];
      setState((prev) => ({
        ...prev,
        on: first.on,
        effect: first.effect,
        brightness: first.brightness,
        speed: first.speed,
        r: first.r,
        g: first.g,
        b: first.b,
        activeScript: script.name,
      }));
      setActiveStepIndex(0);

      // In demo mode, simulate autonomous step progression locally so the user sees live playback
      if (mode === 'demo') {
        const scheduleStep = (stepIdx: number) => {
          const step = script.steps[stepIdx];
          if (!step) return;
          setActiveStepIndex(stepIdx);
          setState((prev) => ({
            ...prev,
            on: step.on,
            effect: step.effect,
            brightness: step.brightness,
            speed: step.speed,
            r: step.r,
            g: step.g,
            b: step.b,
            activeScript: script.name,
          }));

          demoScriptTimerRef.current = window.setTimeout(() => {
            const nextIdx = stepIdx + 1;
            if (nextIdx < script.steps.length) {
              scheduleStep(nextIdx);
            } else if (script.loop) {
              scheduleStep(0);
            } else {
              setActiveStepIndex(null);
              setState((prev) => ({ ...prev, activeScript: '' }));
            }
          }, step.durationMs);
        };
        scheduleStep(0);
        showToast(`Running "${script.name}" (Demo playback)`);
        return;
      }

      try {
        await transportRef.current?.runScript(script);
        showToast(
          `Running "${script.name}" on ${hardwareMode === 'arduino' ? 'Arduino Uno' : 'ESP32'}.`
        );
      } catch {
        showToast(
          `Could not send "${script.name}" — verify ${hardwareMode === 'arduino' ? 'Arduino' : 'ESP32'} connection.`
        );
      }
    },
    [hardwareMode, mode, showToast, stopDemoScriptRunner]
  );

  const handleSaveScripts = useCallback(
    (nextScripts: AutomationScript[]) => {
      setScripts(nextScripts);
      saveScripts(nextScripts);
      showToast('Automation scripts saved.');
    },
    [showToast]
  );

  const handleVoiceResult = useCallback(
    (result: VoiceParseResult) => {
      if (!result.matched) return;
      if (result.stopScript) {
        handleStopScript();
        return;
      }
      if (result.runScriptId) {
        const target = scripts.find((s) => s.id === result.runScriptId);
        if (target) {
          handleRunScript(target);
        }
        return;
      }
      if (result.stateUpdate) {
        handleStateChange(result.stateUpdate, true);
        showToast(result.summary);
      }
    },
    [handleRunScript, handleStateChange, handleStopScript, scripts, showToast]
  );

  const handleHardwareModeChange = useCallback(
    (nextHw: HardwareMode) => {
      stopDemoScriptRunner();
      const t = transportRef.current!;
      const nextMode = t.setHardwareMode(nextHw);
      setHardwareMode(nextHw);
      setMode(nextMode);
      setStatus('disconnected');
      if (nextHw === 'arduino') {
        setStatusMessage('Arduino + HC-05 mode ready — select HC-05 Bluetooth or USB COM port.');
        showToast('Switched to Arduino + HC-05 Bluetooth Mode (up to 350 LEDs).');
      } else {
        setStatusMessage(`ESP32 mode ready (${t.getHost()})`);
        showToast('Switched to ESP32 Controller Mode (Wi-Fi / Cloud / BLE).');
        if (nextMode === 'wifi') {
          t.connect();
        }
      }
    },
    [showToast, stopDemoScriptRunner]
  );

  const handleModeChange = useCallback(
    (nextMode: ConnectionMode) => {
      stopDemoScriptRunner();
      setMode(nextMode);
      const t = transportRef.current!;
      t.setMode(nextMode);
      if (nextMode === 'demo') {
        t.connect();
      } else if (nextMode === 'cloud') {
        if (t.getCloudConfig().cloudKey.trim()) {
          t.connect();
        } else {
          setStatus('disconnected');
          setStatusMessage('Pair via Wi-Fi once or scan a Lumina Pairing QR to connect over Cloud');
        }
      } else if (nextMode === 'bt-classic') {
        setStatus('disconnected');
        setStatusMessage('Select your paired HC-05 device below to connect (9600 baud)');
      } else if (nextMode === 'usb-serial') {
        setStatus('disconnected');
        setStatusMessage('Select your Arduino Uno USB COM port below to connect (115200 baud)');
      } else {
        setStatus('disconnected');
        setStatusMessage(
          nextMode === 'wifi'
            ? `Ready to connect to ${t.getHost()}`
            : 'Tap Pair & Connect BLE to link Lumina-ESP32'
        );
      }
    },
    [stopDemoScriptRunner]
  );

  const handleListArduinoDevices = useCallback(async (kind: 'bt-classic' | 'usb-serial') => {
    return transportRef.current!.listArduinoDevices(kind);
  }, []);

  const handleConnectArduinoDevice = useCallback(
    async (device?: SerialDeviceItem) => {
      const t = transportRef.current!;
      const ok = await t.connectArduinoDevice(device);
      setSelectedArduinoDevice(t.getSelectedArduinoDevice());
      if (ok) {
        showToast(
          `Connected to ${t.getSelectedArduinoDevice()?.name || 'Arduino Uno'}.`
        );
      }
    },
    [showToast]
  );

  const handleDisconnectArduino = useCallback(async () => {
    await transportRef.current?.disconnectArduino();
    setStatus('disconnected');
    setStatusMessage('Arduino serial link disconnected.');
  }, []);

  const handlePingArduino = useCallback(async () => {
    await transportRef.current?.pingArduino();
    showToast('Sent PING & STATUS sync to Arduino Uno.');
  }, [showToast]);

  const handleResetArduinoWhite = useCallback(async () => {
    await transportRef.current?.resetArduinoAllWhite();
    showToast('Reset all 350 LEDs to Solid White.');
  }, [showToast]);

  const handleConnect = useCallback(async (explicitHost?: string) => {
    const t = transportRef.current!;
    if (explicitHost) {
      const normalized = t.setHost(explicitHost);
      setHost(normalized);
    }
    const ok = await t.connect(explicitHost);
    if (ok) {
      const activeMode = t.getMode();
      setHost(t.getHost());
      setCloudConfig(t.getCloudConfig());
      showToast(
        activeMode === 'ble'
          ? 'Connected via Bluetooth BLE.'
          : activeMode === 'cloud'
            ? 'Connected to Lumina Cloud Relay.'
            : `Connected to ${t.getHost()}.`
      );
    }
  }, [showToast]);

  const handleDisconnectCloud = useCallback(() => {
    transportRef.current?.disconnectCloud();
    setStatus('disconnected');
    setStatusMessage('Cloud Relay disconnected.');
  }, []);

  const handleScanWifiNetworks = useCallback(async () => {
    return transportRef.current!.scanWifiNetworks();
  }, []);

  const handleUpdateRemoteConfig = useCallback(
    async (cfg: Partial<RemoteCloudConfig>) => {
      const res = await transportRef.current!.updateRemoteConfig(cfg);
      setCloudConfig(res.config);
      if (res.ok) showToast(res.message);
      return res;
    },
    [showToast]
  );

  const handlePairFromRemoteQr = useCallback(
    async (payload: RemotePairingPayload) => {
      const t = transportRef.current!;
      const updated = t.setCloudConfig({
        enabled: true,
        cloudKey: payload.cloudKey,
        wssUrl: payload.wssUrl,
        ...(payload.broker ? { broker: payload.broker } : {}),
        ...(payload.port ? { port: payload.port } : {}),
        ...(payload.username !== undefined ? { username: payload.username } : {}),
        ...(payload.password !== undefined ? { password: payload.password } : {}),
      });
      setCloudConfig(updated);
      if (payload.ip) {
        const cleanIp = t.setHost(payload.ip);
        setHost(cleanIp);
      }
      t.setMode('cloud');
      setMode('cloud');
      const ok = await t.connect();
      showToast(
        ok
          ? `Paired & connected to Cloud Relay (${payload.cloudKey}).`
          : `Saved Pairing Key (${payload.cloudKey}). Tap Connect Anywhere to retry.`
      );
    },
    [showToast]
  );

  const handleDiscoverWifi = useCallback(
    async (onProgress: (msg: string) => void): Promise<DiscoverResult | null> => {
      const t = transportRef.current!;
      const found = await t.discoverWifiDevice(onProgress);
      if (!found) {
        showToast('No Lumina ESP32 found. Check power, Wi-Fi, or try Bluetooth BLE.');
        return null;
      }

      setHost(found.host);
      setCloudConfig(t.getCloudConfig());

      if (found.viaCloudFallback) {
        t.setMode('cloud');
        setMode('cloud');
        await t.connect();
        showToast(
          `Found Lumina on ${found.info.ssid || 'home Wi-Fi'} (${found.host}) — switched to Cloud mode!`
        );
        return found;
      }

      t.setMode('wifi');
      setMode('wifi');
      await t.connect(found.host);
      showToast(`Discovered Lumina ESP32 at ${found.host}`);
      return found;
    },
    [showToast]
  );

  const handleDisconnectBle = useCallback(async () => {
    await transportRef.current?.disconnectBle();
    setStatus('disconnected');
    setStatusMessage('Bluetooth BLE disconnected.');
  }, []);

  const handleUpdateWifiCreds = useCallback(async (creds: WifiCredentialsPayload) => {
    const res = await transportRef.current!.updateWifiCredentials(creds);
    if (res.ok) showToast(res.message);
    return res;
  }, [showToast]);

  const heading = TAB_HEADINGS[activeTab];
  const connectionLabel =
    mode === 'demo'
      ? hardwareMode === 'arduino'
        ? 'Arduino Demo'
        : 'Studio Demo'
      : status === 'connected'
        ? mode === 'ble'
          ? 'BLE Connected'
          : mode === 'bt-classic'
            ? `HC-05 · ${selectedArduinoDevice?.address || 'BT'}`
            : mode === 'usb-serial'
              ? `USB · ${selectedArduinoDevice?.address || 'COM'}`
              : mode === 'cloud'
                ? cloudDeviceOnline
                  ? 'Cloud · Online'
                  : 'Cloud Relay'
                : deviceInfo?.ip || host
        : status === 'connecting'
          ? 'Connecting...'
          : 'Offline';

  const ModeIcon =
    mode === 'cloud'
      ? Globe
      : mode === 'ble' || mode === 'bt-classic'
        ? Bluetooth
        : mode === 'usb-serial'
          ? Usb
          : mode === 'demo'
            ? Radio
            : Wifi;

  const quickHeaderModes: ConnectionMode[] =
    hardwareMode === 'arduino' ? ['bt-classic', 'usb-serial', 'demo'] : ['wifi', 'cloud', 'ble'];

  return (
    <div className="lumina-shell" style={shellStyle}>
      {/* Subtle Live Reactive Top Ambient Wash */}
      <div className="lumina-ambient-wash" aria-hidden="true" />
      <div className="electron-drag-strip" aria-hidden="true" />

      {/* Desktop Architectural Left Rail */}
      <aside className="lumina-rail" aria-label="Primary navigation">
        <div className="brand-lockup">
          <div className="brand-mark">
            <span
              className="brand-mark-dot"
              style={{
                backgroundColor: state.on
                  ? `rgb(${state.r}, ${state.g}, ${state.b})`
                  : '#3C424D',
                boxShadow: state.on
                  ? `0 0 12px rgba(${state.r}, ${state.g}, ${state.b}, 0.85)`
                  : 'none',
              }}
            />
          </div>
          <div>
            <div className="brand-title">Lumina</div>
            <div className="brand-sub">
              {hardwareMode === 'arduino' ? 'Arduino + HC-05' : 'ESP32 Studio'}
            </div>
          </div>
        </div>

        {/* Quick Controller Hardware Mode Switcher */}
        <div className="rail-hw-toggle" role="group" aria-label="Controller Hardware Mode">
          <button
            type="button"
            className={`rail-hw-btn ${hardwareMode === 'esp32' ? 'active' : ''}`}
            onClick={() => handleHardwareModeChange('esp32')}
          >
            ESP32
          </button>
          <button
            type="button"
            className={`rail-hw-btn ${hardwareMode === 'arduino' ? 'active' : ''}`}
            onClick={() => handleHardwareModeChange('arduino')}
          >
            Arduino
          </button>
        </div>

        <nav className="rail-nav">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`rail-item ${activeTab === id ? 'active' : ''}`}
              onClick={() => setActiveTab(id)}
            >
              <Icon size={17} />
              <span>{label}</span>
              {id === 'scripts' && state.activeScript && (
                <span className="rail-badge">LIVE</span>
              )}
            </button>
          ))}
        </nav>

        <div className="rail-footer">
          <button
            type="button"
            className="rail-voice-btn"
            onClick={() => setVoiceOpen(true)}
          >
            <Mic size={15} /> Voice Command
          </button>

          <div className="rail-telemetry">
            <div className="telemetry-row">
              <span>Link</span>
              <span className="mono" style={{ color: 'var(--text-primary)' }}>
                {mode.toUpperCase()}
              </span>
            </div>
            <div className="telemetry-row">
              <span>Strip</span>
              <span className="mono">{state.numLeds} WS2812B</span>
            </div>
            <div className="telemetry-row">
              <span>Draw</span>
              <span className="mono">
                {power.effectiveMa} mA · {power.watts}W
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="lumina-main">
        {/* Mobile Top Bar */}
        <header className="mobile-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="brand-mark" style={{ width: 28, height: 28 }}>
              <span
                className="brand-mark-dot"
                style={{
                  backgroundColor: state.on
                    ? `rgb(${state.r}, ${state.g}, ${state.b})`
                    : '#3C424D',
                  boxShadow: state.on
                    ? `0 0 10px rgba(${state.r}, ${state.g}, ${state.b}, 0.8)`
                    : 'none',
                }}
              />
            </div>
            <div>
              <div className="brand-title" style={{ fontSize: 15 }}>
                Lumina
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {connectionLabel}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="status-pill"
              onClick={() => setActiveTab('device')}
              aria-label="Connection status"
            >
              <span className={`status-dot ${status}`} />
              <ModeIcon size={12} />
              <span className="mono" style={{ fontSize: 11 }}>
                {mode.toUpperCase()}
              </span>
            </button>
            <button
              type="button"
              className={`power-btn ${state.on ? 'is-on' : ''}`}
              style={{ height: 34, padding: '0 12px' }}
              onClick={handleTogglePower}
              aria-label={state.on ? 'Turn lights off' : 'Turn lights on'}
            >
              <Power size={15} />
            </button>
          </div>
        </header>

        <main className="lumina-workspace">
          {/* Desktop Workspace Header */}
          <div className="workspace-header">
            <div className="workspace-heading">
              <h1>{heading.title}</h1>
              <p>{heading.subtitle}</p>
            </div>
            <div className="header-actions">
              <div
                className="status-pill"
                style={{ padding: 3, gap: 2, cursor: 'default' }}
                role="group"
                aria-label="Quick transport switch"
              >
                {quickHeaderModes.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      handleModeChange(m);
                      if (m === 'wifi' || m === 'ble') {
                        handleConnect();
                      } else if (m === 'cloud' && !cloudConfig.cloudKey.trim()) {
                        setActiveTab('device');
                      } else if (m === 'bt-classic' || m === 'usb-serial') {
                        setActiveTab('device');
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      border: 'none',
                      borderRadius: 999,
                      padding: '5px 9px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: mode === m ? 'var(--bg-surface-3)' : 'transparent',
                      color: mode === m ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    }}
                    title={`Switch to ${m.toUpperCase()} mode`}
                  >
                    {m === 'wifi' && <Wifi size={12} />}
                    {m === 'cloud' && <Globe size={12} />}
                    {(m === 'ble' || m === 'bt-classic') && <Bluetooth size={12} />}
                    {m === 'usb-serial' && <Usb size={12} />}
                    {m === 'demo' && <Radio size={12} />}
                    {m === 'wifi'
                      ? 'Wi-Fi'
                      : m === 'cloud'
                        ? 'Cloud'
                        : m === 'ble'
                          ? 'BLE'
                          : m === 'bt-classic'
                            ? 'HC-05'
                            : m === 'usb-serial'
                              ? 'USB'
                              : 'Demo'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="status-pill"
                onClick={() => setActiveTab('device')}
                title={statusMessage}
              >
                <span className={`status-dot ${status}`} />
                <ModeIcon size={13} />
                <span className="mono">{connectionLabel}</span>
              </button>

              <button
                type="button"
                className={`power-btn ${state.on ? 'is-on' : ''}`}
                onClick={handleTogglePower}
              >
                <Power size={15} />
                {state.on ? 'On' : 'Off'}
              </button>
            </div>
          </div>

          {/* Active Autonomous Script Banner */}
          {state.activeScript && (
            <div className="script-banner" role="status">
              <div className="script-banner-left">
                <span className="script-live-dot" />
                <span style={{ fontSize: 13, fontWeight: 500 }}>
                  Running automation: <strong>{state.activeScript}</strong>
                  {activeStepIndex !== null ? ` · Step ${activeStepIndex + 1}` : ''}
                </span>
              </div>
              <button type="button" className="btn btn-sm btn-danger" onClick={handleStopScript}>
                <Square size={12} /> Stop
              </button>
            </div>
          )}

          {/* Always-visible Live Strip Diffuser Visualizer */}
          <StripVisualizer state={state} />

          {/* Active View */}
          {activeTab === 'control' && (
            <div className="control-grid">
              <ColorWheel state={state} onChange={handleStateChange} />
              <EffectsPanel
                state={state}
                onChange={handleStateChange}
                onOpenZones={() => setActiveTab('zones')}
              />
            </div>
          )}

          {activeTab === 'zones' && (
            <ZonesView
              state={state}
              maxZones={hardwareMode === 'arduino' ? 6 : 8}
              onApplySegments={handleApplySegments}
            />
          )}

          {activeTab === 'scripts' && (
            <AutomationsView
              scripts={scripts}
              activeScriptName={state.activeScript}
              activeStepIndex={activeStepIndex}
              onRunScript={handleRunScript}
              onStopScript={handleStopScript}
              onSaveScripts={handleSaveScripts}
            />
          )}

          {activeTab === 'device' && (
            <DeviceView
              hardwareMode={hardwareMode}
              mode={mode}
              status={status}
              statusMessage={statusMessage}
              host={host}
              deviceInfo={deviceInfo}
              cloudConfig={cloudConfig}
              cloudDeviceOnline={cloudDeviceOnline}
              selectedArduinoDevice={selectedArduinoDevice}
              state={state}
              bleSupported={transportRef.current?.isBleSupported() ?? false}
              onHardwareModeChange={handleHardwareModeChange}
              onModeChange={handleModeChange}
              onConnect={handleConnect}
              onDiscoverWifi={handleDiscoverWifi}
              onDisconnectBle={handleDisconnectBle}
              onDisconnectCloud={handleDisconnectCloud}
              onListArduinoDevices={handleListArduinoDevices}
              onConnectArduinoDevice={handleConnectArduinoDevice}
              onDisconnectArduino={handleDisconnectArduino}
              onPingArduino={handlePingArduino}
              onResetArduinoWhite={handleResetArduinoWhite}
              onStateChange={handleStateChange}
              onUpdateWifiCreds={handleUpdateWifiCreds}
              onScanWifiNetworks={handleScanWifiNetworks}
              onUpdateRemoteConfig={handleUpdateRemoteConfig}
              onPairFromRemoteQr={handlePairFromRemoteQr}
            />
          )}
        </main>
      </div>

      {/* Mobile Native Bottom Tab Bar */}
      <nav className="mobile-tabbar" aria-label="Mobile navigation">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`mobile-tab-btn ${activeTab === id ? 'active' : ''}`}
            onClick={() => setActiveTab(id)}
          >
            <Icon size={20} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {/* Voice Assistant Orb & Modal */}
      <VoiceAssistant
        open={voiceOpen}
        onOpenChange={setVoiceOpen}
        state={state}
        scripts={scripts}
        onExecuteResult={handleVoiceResult}
      />

      {/* Toast Notification */}
      {toast && (
        <div className="toast-bar" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
