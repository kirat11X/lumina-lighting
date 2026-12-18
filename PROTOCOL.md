# Lumina Smart Lighting Protocol Specification (v2.0)

Shared contract between the **ESP32-D0WDQ6 firmware** (`firmware/lumina_esp32`) and the **Lumina React + Capacitor + Electron app** (`app/`).

## 1. Hardware & Identity
- **MCU:** ESP32-D0WDQ6 (4 MB Flash, `PartitionScheme=huge_app`)
- **LED Strip:** WS2812B (5V addressable), `GPIO 16` (`DIN`), default `200` LEDs (configurable `1..300`), default color order `NEO_GRB` (configurable `GRB` / `RGB`), power limiter default `4500 mA` (for 5V 5A LM25 supply).
- **Default Wi-Fi (initial NVS seed):** SSID `TP-LINK_994E`, Password `34305027` (2.4 GHz).
- **mDNS Hostname:** `lumina.local` (HTTP port `80`)
- **Fallback AP:** `Lumina-Setup` (password `lumina1234`) if STA cannot connect for >25s; continues periodic STA reconnect attempts.

## 2. Bluetooth Low Energy (BLE GATT)
- **Device Name:** `Lumina-ESP32`
- **Service UUID:** `4fafc201-1fb5-459e-8fcc-c5c9c331914b`
- **Command Characteristic UUID (Write / Write No Response):** `beb5483e-36e1-4688-b7f5-ea07361b26a8`
  - Accepts UTF-8 JSON commands (same schema as `POST /api/state`, `POST /api/segments`, or `POST /api/script` when wrapped with `"cmd"` or plain state fields).
  - Supports multi-packet framing terminated by newline `\n` (or single packet if complete JSON `{...}`).
- **State Characteristic UUID (Read / Notify):** `beb5483e-36e1-4688-b7f5-ea07361b26a9`
  - Returns compact JSON state snapshot.

## 3. HTTP REST API (Port 80)
All responses return `Content-Type: application/json` and CORS headers:
- `Access-Control-Allow-Origin: *`
- `Access-Control-Allow-Methods: GET, POST, OPTIONS`
- `Access-Control-Allow-Headers: Content-Type`

### `GET /api/info`
```json
{
  "name": "Lumina",
  "device": "ESP32-D0WDQ6",
  "ip": "192.168.0.105",
  "mdns": "lumina.local",
  "ssid": "TP-LINK_994E",
  "rssi": -48,
  "mac": "94:54:c5:b6:f8:ec",
  "gpio": 16,
  "bleName": "Lumina-ESP32",
  "bleService": "4fafc201-1fb5-459e-8fcc-c5c9c331914b",
  "maxLeds": 300,
  "firmware": "1.0.0"
}
```

### `GET /api/state`
```json
{
  "on": true,
  "brightness": 160,
  "r": 0,
  "g": 255,
  "b": 0,
  "effect": "solid",
  "speed": 50,
  "intensity": 60,
  "numLeds": 200,
  "rgbOrder": "GRB",
  "maxMa": 4500,
  "activeScript": "",
  "segments": [
    { "start": 0, "end": 199, "r": 0, "g": 255, "b": 0 }
  ]
}
```

### `POST /api/state`
Partial JSON update — any subset of fields:
- `on`: boolean
- `brightness`: integer `0..255`
- `r`, `g`, `b`: integer `0..255`
- `hex`: string `"#RRGGBB"` (optional convenience, overrides r/g/b)
- `effect`: `"solid" | "rainbow" | "breathe" | "chase" | "fire" | "aurora" | "sunset" | "ocean" | "comet" | "sparkle" | "strobe" | "segments"`
- `speed`: integer `1..100`
- `intensity`: integer `1..100`
- `numLeds`: integer `1..300`
- `rgbOrder`: `"GRB" | "RGB"`
- `maxMa`: integer `500..10000`
- `activeScript`: string (setting manual state clears any running script unless `keepScript: true`)

### `POST /api/segments`
```json
{
  "segments": [
    { "start": 0, "end": 49, "r": 255, "g": 80, "b": 0 },
    { "start": 50, "end": 99, "r": 0, "g": 180, "b": 255 }
  ]
}
```
Applies per-zone colors and sets `effect` to `"segments"`.

### `POST /api/script`
Starts or stops a multi-step lighting automation script running autonomously on the ESP32:
```json
{
  "name": "Movie Night",
  "loop": true,
  "steps": [
    { "durationMs": 5000, "on": true, "effect": "sunset", "brightness": 75, "speed": 25, "r": 255, "g": 90, "b": 20 },
    { "durationMs": 8000, "on": true, "effect": "breathe", "brightness": 55, "speed": 20, "r": 255, "g": 120, "b": 30 }
  ]
}
```
Stop script: `{ "stop": true }`.

### `POST /api/wifi`
```json
{
  "ssid": "TP-LINK_994E",
  "password": "********"
}
```
Saves credentials to NVS and reconnects cleanly.


---

## 4. v2.0 Extensions — Wi-Fi Scan, BLE Wi-Fi Provisioning & Control Anywhere (MQTT Cloud Relay)

### `GET /api/info` (additional fields in v2.0)
```json
{
  "firmware": "2.0.0",
  "cloudEnabled": true,
  "cloudConnected": true,
  "cloudBroker": "broker.emqx.io",
  "cloudPort": 1883,
  "cloudWssUrl": "wss://broker.emqx.io:8084/mqtt",
  "cloudKey": "lumina-9454c5b6f8ec-a7f3c9"
}
```

### `GET /api/wifi/scan`
Scans nearby 2.4 GHz Wi-Fi networks and returns sorted by strongest signal:
```json
{
  "networks": [
    { "ssid": "TP-LINK_994E", "rssi": -49, "secure": true, "channel": 1 }
  ]
}
```

### `GET /api/remote` & `POST /api/remote`
Get or update Cloud Relay (MQTT) configuration persisted in NVS:
```json
{
  "enabled": true,
  "broker": "broker.emqx.io",
  "port": 1883,
  "wssUrl": "wss://broker.emqx.io:8084/mqtt",
  "cloudKey": "lumina-9454c5b6f8ec-a7f3c9",
  "username": "",
  "password": ""
}
```

### MQTT Cloud Relay Topics (Control From Anywhere)
ESP32 connects outbound via TCP `1883` (`PubSubClient`); App connects via WebSockets TLS (`wss://broker.emqx.io:8084/mqtt` or custom broker WSS URL):
- **Command topic (App -> ESP32):** `lumina/v1/<cloudKey>/cmd`
  - Accepts any state JSON (`{"on":true,"r":0,"g":255,"b":0,...}`), OR wrapped commands:
    - `{"cmd":"segments","segments":[...]}`
    - `{"cmd":"script","name":"...","loop":true,"steps":[...]}` or `{"cmd":"script","stop":true}`
    - `{"cmd":"wifi","ssid":"...","password":"..."}`
    - `{"cmd":"sync"}` (forces immediate state + info publish)
- **State topic (ESP32 -> App, retained):** `lumina/v1/<cloudKey>/state`
- **Info topic (ESP32 -> App, retained):** `lumina/v1/<cloudKey>/info`
- **Online LWT status (ESP32 -> App, retained):** `lumina/v1/<cloudKey>/status` (`"online"` or `"offline"`)

### BLE Wi-Fi Provisioning Command
Writing `{"cmd":"wifi","ssid":"NewSSID","password":"NewPassword"}\n` to the BLE Command Characteristic (`beb5483e-36e1-4688-b7f5-ea07361b26a8`) saves the new Wi-Fi credentials to NVS and connects the ESP32 immediately even when offline from Wi-Fi!
