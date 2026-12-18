const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const dgram = require('dgram');
const os = require('os');
const { spawn, execFile } = require('child_process');

const BLE_SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
const UDP_DISCOVER_PORT = 4210;
const UDP_DISCOVER_MSG = Buffer.from('LUMINA_DISCOVER', 'utf8');

let mainWindow = null;

function isLuminaInfo(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return (
    obj.bleService === BLE_SERVICE_UUID ||
    obj.name === 'Lumina' ||
    (typeof obj.device === 'string' && obj.device.includes('ESP32') && typeof obj.ip === 'string')
  );
}

function ipToInt(ip) {
  const parts = ip.split('.').map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIp(num) {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

function getActiveNetworkTargets() {
  const broadcasts = new Set(['255.255.255.255']);
  const prefixes = new Set();

  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!Array.isArray(entries)) continue;
    for (const info of entries) {
      if (!info || info.internal) continue;
      if (info.family !== 'IPv4' && info.family !== 4) continue;
      const ip = info.address;
      if (!ip || ip.startsWith('169.254.') || ip.startsWith('127.')) continue;

      const ipNum = ipToInt(ip);
      const maskNum = ipToInt(info.netmask || '255.255.255.0');
      if (ipNum !== null && maskNum !== null) {
        const bcast = (ipNum | (~maskNum >>> 0)) >>> 0;
        broadcasts.add(intToIp(bcast));
      }

      const parts = ip.split('.');
      if (parts.length === 4) {
        prefixes.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }

  return {
    broadcasts: Array.from(broadcasts),
    prefixes: Array.from(prefixes),
  };
}

function probeHttpInfo(candidate, timeoutMs = 1000) {
  return new Promise((resolve) => {
    if (!candidate || typeof candidate !== 'string') {
      resolve(null);
      return;
    }
    const clean = candidate.trim().replace(/\/+$/, '');
    if (!clean) {
      resolve(null);
      return;
    }
    const urlStr = /^https?:\/\//i.test(clean) ? `${clean}/api/info` : `http://${clean}/api/info`;
    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr);
    } catch {
      resolve(null);
      return;
    }

    const client = parsedUrl.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };

    const req = client.get(
      parsedUrl,
      {
        timeout: timeoutMs,
        headers: { Accept: 'application/json' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish(null);
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 16384) {
            req.destroy();
            finish(null);
          }
        });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            if (isLuminaInfo(json)) {
              finish({
                host: /^https?:\/\//i.test(clean) ? clean : json.ip || clean,
                info: json,
              });
              return;
            }
          } catch {
            // ignore non-JSON
          }
          finish(null);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => {
      finish(null);
    });
  });
}

function udpBroadcastDiscover(broadcastTargets, timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let secondBurstTimer = null;
    let socket = null;

    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (secondBurstTimer) clearTimeout(secondBurstTimer);
      if (socket) {
        try {
          socket.close();
        } catch {
          // ignore
        }
      }
      resolve(result);
    };

    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      cleanup(null);
      return;
    }

    socket.on('error', () => {
      cleanup(null);
    });

    socket.on('message', async (msg, rinfo) => {
      try {
        const text = msg.toString('utf8').trim();
        const json = JSON.parse(text);
        if (isLuminaInfo(json)) {
          const ip = json.ip || rinfo.address;
          // If UDP reply is compact, try quick HTTP info enrichment (falls back to UDP JSON)
          const enriched =
            json.mac && json.firmware
              ? { host: ip, info: json, method: 'udp' }
              : (await probeHttpInfo(ip, 900)) || { host: ip, info: json };
          cleanup({ host: enriched.host || ip, info: enriched.info, method: 'udp' });
        }
      } catch {
        // Ignore unrelated UDP packets
      }
    });

    const sendBurst = () => {
      if (!socket || settled) return;
      for (const addr of broadcastTargets) {
        try {
          socket.send(UDP_DISCOVER_MSG, 0, UDP_DISCOVER_MSG.length, UDP_DISCOVER_PORT, addr);
        } catch {
          // Ignore per-interface send errors
        }
      }
    };

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // ignore
      }
      sendBurst();
      secondBurstTimer = setTimeout(sendBurst, 350);
    });

    timer = setTimeout(() => cleanup(null), timeoutMs);
  });
}

async function discoverEsp32Native(savedHost) {
  const { broadcasts, prefixes } = getActiveNetworkTargets();

  // Stage A + B simultaneously: UDP broadcast (port 4210) + fast Node http.get priority probes
  const priorityHosts = Array.from(
    new Set([savedHost, '192.168.0.104', 'lumina.local', '192.168.4.1'].filter(Boolean))
  );

  const raceFirstHit = (promises) =>
    new Promise((resolve) => {
      let remaining = promises.length;
      if (remaining === 0) {
        resolve(null);
        return;
      }
      let won = false;
      for (const p of promises) {
        Promise.resolve(p)
          .then((res) => {
            if (res && !won) {
              won = true;
              resolve(res);
            } else {
              remaining -= 1;
              if (remaining === 0 && !won) resolve(null);
            }
          })
          .catch(() => {
            remaining -= 1;
            if (remaining === 0 && !won) resolve(null);
          });
      }
    });

  const fastPromises = [
    udpBroadcastDiscover(broadcasts, 1200),
    ...priorityHosts.map((h) =>
      probeHttpInfo(h, 1200).then((hit) => (hit ? { ...hit, method: 'direct' } : null))
    ),
  ];

  const fastHit = await raceFirstHit(fastPromises);
  if (fastHit) {
    return fastHit;
  }

  // Stage C: Fallback Node http.get subnet scan across active interface /24 prefixes
  const scanPrefixes = Array.from(new Set([...prefixes, '192.168.0']));
  for (const prefix of scanPrefixes) {
    const ips = [];
    for (let i = 2; i <= 254; i++) {
      ips.push(`${prefix}.${i}`);
    }
    const batchSize = 32;
    for (let offset = 0; offset < ips.length; offset += batchSize) {
      const batch = ips.slice(offset, offset + batchSize);
      const results = await Promise.all(batch.map((ip) => probeHttpInfo(ip, 700)));
      const hit = results.find((r) => r !== null);
      if (hit) {
        return { ...hit, method: 'subnet' };
      }
    }
  }

  return null;
}

ipcMain.handle('lumina:discover', async (_event, savedHost) => {
  return discoverEsp32Native(savedHost);
});

// ----------------------------------------------------------------------------
// Windows Serial / HC-05 Bluetooth Classic COM Bridge (Zero-Native-Compile)
// ----------------------------------------------------------------------------
let serialBridgeProc = null;
let serialBridgeBuffer = '';

function resolveSerialBridgePath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'serial_bridge.ps1') : null,
    path.join(__dirname, 'serial_bridge.ps1'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.join(__dirname, 'serial_bridge.ps1');
}

function stopSerialBridge(notifyRenderer = false) {
  if (!serialBridgeProc) return;
  const proc = serialBridgeProc;
  serialBridgeProc = null;
  serialBridgeBuffer = '';
  try {
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.write('QUIT\n');
      proc.stdin.end();
    }
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      if (!proc.killed) proc.kill();
    } catch {
      // ignore
    }
  }, 250);
  if (notifyRenderer && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lumina:serial-closed');
  }
}

function listWindowsSerialPorts() {
  return new Promise((resolve) => {
    const psScript = `
      $items = @()
      $seen = @{}
      try {
        $pnp = Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" -ErrorAction Stop
        foreach ($d in $pnp) {
          if ($d.Name -match '\\((COM\\d+)\\)') {
            $com = $matches[1]
            $seen[$com] = $true
            $desc = ($d.Name + ' ' + $d.PNPDeviceID)
            $isBt = ($desc -match 'Bluetooth|BTHENUM|HC-05|HC-06|SPP')
            $items += [PSCustomObject]@{
              id = $com
              name = $d.Name
              address = $com
              kind = $(if ($isBt) { 'bt-classic' } else { 'usb-serial' })
              baudRate = $(if ($isBt) { 9600 } else { 115200 })
            }
          }
        }
      } catch {}
      try {
        foreach ($com in [System.IO.Ports.SerialPort]::GetPortNames()) {
          if (-not $seen.ContainsKey($com)) {
            $items += [PSCustomObject]@{
              id = $com
              name = "Serial Port ($com)"
              address = $com
              kind = 'usb-serial'
              baudRate = 115200
            }
          }
        }
      } catch {}
      if ($items.Count -eq 0) { '[]' } else { $items | ConvertTo-Json -Compress }
    `;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          const arr = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
          resolve(arr);
        } catch {
          resolve([]);
        }
      }
    );
  });
}

ipcMain.handle('lumina:listSerialPorts', async () => {
  if (process.platform !== 'win32') return [];
  return listWindowsSerialPorts();
});

ipcMain.handle('lumina:serialConnect', async (_event, port, baudRate) => {
  stopSerialBridge(false);

  const safePort = String(port || '').trim();
  const safeBaud = Number(baudRate) || 9600;
  if (!safePort) {
    return { ok: false, error: 'Missing COM port name.' };
  }

  const scriptPath = resolveSerialBridgePath();
  if (!fs.existsSync(scriptPath)) {
    return { ok: false, error: `Serial bridge script not found at ${scriptPath}` };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };

    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-Port',
        safePort,
        '-Baud',
        String(safeBaud),
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );

    serialBridgeProc = proc;
    serialBridgeBuffer = '';

    const startupTimer = setTimeout(() => {
      if (!settled) {
        stopSerialBridge(false);
        finish({ ok: false, error: `Timed out opening ${safePort} (${safeBaud} baud).` });
      }
    }, 9000);

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      serialBridgeBuffer += chunk;
      while (true) {
        const idx = serialBridgeBuffer.indexOf('\n');
        if (idx < 0) break;
        const rawLine = serialBridgeBuffer.slice(0, idx).replace(/\r$/, '');
        serialBridgeBuffer = serialBridgeBuffer.slice(idx + 1);
        if (!rawLine) continue;

        if (rawLine.startsWith('READY:')) {
          clearTimeout(startupTimer);
          finish({ ok: true, port: safePort, baudRate: safeBaud });
        } else if (rawLine.startsWith('ERR:')) {
          clearTimeout(startupTimer);
          const msg = rawLine.slice(4).trim() || `Failed to open ${safePort}`;
          stopSerialBridge(false);
          finish({ ok: false, error: msg });
        } else if (rawLine.startsWith('RX:')) {
          const line = rawLine.slice(3);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('lumina:serial-data', line);
          }
        }
      }
    });

    proc.on('error', (err) => {
      clearTimeout(startupTimer);
      if (serialBridgeProc === proc) serialBridgeProc = null;
      finish({ ok: false, error: err.message });
    });

    proc.on('exit', () => {
      clearTimeout(startupTimer);
      const wasActive = serialBridgeProc === proc;
      if (wasActive) {
        serialBridgeProc = null;
        serialBridgeBuffer = '';
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('lumina:serial-closed');
        }
      }
      finish({ ok: false, error: `Serial bridge exited before opening ${safePort}.` });
    });
  });
});

ipcMain.handle('lumina:serialWrite', async (_event, data) => {
  if (!serialBridgeProc || !serialBridgeProc.stdin || serialBridgeProc.stdin.destroyed) {
    return { ok: false, error: 'Serial port not connected.' };
  }
  const cleanLine = String(data || '').replace(/\r?\n/g, '').trim();
  if (!cleanLine) return { ok: true };
  try {
    serialBridgeProc.stdin.write(`TX:${cleanLine}\n`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('lumina:serialDisconnect', async () => {
  stopSerialBridge(false);
  return { ok: true };
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 420,
    minHeight: 640,
    backgroundColor: '#0B0C0E',
    title: 'Lumina',
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
    titleBarOverlay:
      process.platform === 'win32'
        ? {
            color: '#0B0C0E',
            symbolColor: '#9AA1AE',
            height: 36,
          }
        : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Enable Web Bluetooth device auto-selection for Lumina-ESP32
  mainWindow.webContents.on('select-bluetooth-device', (event, deviceList, callback) => {
    event.preventDefault();
    if (!deviceList || deviceList.length === 0) {
      return;
    }
    const preferred =
      deviceList.find((d) => (d.deviceName || '').toLowerCase().includes('lumina')) ||
      deviceList[0];
    if (preferred) {
      callback(preferred.deviceId);
    }
  });

  // Allow camera, microphone & bluetooth permissions cleanly for QR scanning, voice & BLE
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = [
      'media',
      'mediaKeySystem',
      'microphone',
      'camera',
      'bluetooth',
      'notifications',
    ];
    callback(allowed.includes(permission));
  });

  if (typeof session.defaultSession.setPermissionCheckHandler === 'function') {
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      const allowed = ['media', 'microphone', 'camera', 'bluetooth'];
      return allowed.includes(permission);
    });
  }

  const devUrl = process.env.LUMINA_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.commandLine.appendSwitch('enable-experimental-web-platform-features');
app.commandLine.appendSwitch(
  'disable-features',
  'BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights'
);

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  stopSerialBridge(false);
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  stopSerialBridge(false);
});
