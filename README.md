# Lumina — Smart RGB Home Lighting Platform

> **Voice-assisted WS2812B addressable LED controller & cross-platform app (`v2.2.0`) for ESP32 (`Wi-Fi · Cloud Anywhere · BLE`) and Arduino Uno + HC-05 (`Bluetooth Classic SPP · USB Serial`).**

<p align="center">
  <img src="docs/images/dual-platform.jpg" alt="Lumina Desktop and Mobile Showcase" width="90%" />
</p>

## Watch the Launch Showcase

- **Promo Video (`release_2` — 1080p60, Human Neural Voiceover, SFX & Kinetic Captions):** [releases/Lumina-Promo-v2.mp4](releases/Lumina-Promo-v2.mp4)

---

## Downloads (`releases/`)

| Platform | Package | Size | Highlights |
|---|---|---|---|
| **Android Mobile** | [Lumina-Android.apk](releases/Lumina-Android.apk) | 5.00 MB | Native Capacitor Speech Recognition, BLE, **HC-05 Bluetooth Classic SPP**, Camera Wi-Fi QR Scanner, Local Wi-Fi & Cloud Relay |
| **Windows Desktop** | [Lumina-Windows.exe](releases/Lumina-Windows.exe) | 87.31 MB | Standalone portable Electron app with native UDP LAN auto-discovery, Windows COM / HC-05 Serial Bridge, Voice & Webcam QR |
| **Promo Video** | [Lumina-Promo-v2.mp4](releases/Lumina-Promo-v2.mp4) | 13.25 MB | 1080p60 launch showcase demonstrating all MVP views, live color/zone editing, voice control, and hardware switching |

---

## Key Features

### Cross-Platform App (`app/`)
- **Dual Hardware Mode Switcher:** Effortlessly toggle between **ESP32 Controller** (`Wi-Fi`, `Anywhere Cloud`, `BLE`, up to `400` LEDs) and **Arduino + HC-05 Mode** (`Bluetooth Classic SPP`, `Arduino USB Serial`, up to `350` LEDs).
- **Chromatic Control & Live Telemetry:** Smooth HSV spectrum wheel, `2000K–6500K` architectural white temperature slider, tactile luminance pill, real-time 300–400 bulb diffuser visualizer, and live `mA / W` 5V power draw estimation.
- **12 Fluid Lighting Engines:** `Solid`, `Rainbow`, `Breathe`, `Chase`, `Fireplace`, `Aurora`, `Sunset`, `Ocean`, `Comet`, `Sparkle`, `Strobe`, and `Zones`.
- **Multi-Zone Strip Painter:** Split your strip into up to **8 independent bulb ranges** (6 on Arduino Uno) with one-tap architectural gradients.
- **Voice-Assisted Control:** Speak or type natural commands like:
  - *"Change the color to emerald green"* / *"Make it warm white"*
  - *"Brightness 40%"* / *"Turn off the lights"*
  - *"Start aurora mode"* / *"Run movie night"* / *"Set 300 LEDs"*
- **Automation Script Studio:** Curated multi-step routines (*Movie Night*, *Morning Wake-Up*, *Deep Focus*, *Sunset Unwind*, *Party Pulse*, *Night Guard*) plus a full custom script editor (up to 12 steps executed autonomously on ESP32).
- **Wi-Fi QR Setup & Control From Anywhere:** Scan standard `WIFI:T:WPA;S:...;P:...;;` QR codes via camera or image upload, scan nearby 2.4 GHz networks from the ESP32, or control your lights over the internet via outbound **MQTT/WSS Cloud Relay** + scannable **Remote Pairing QR** (no router port-forwarding needed).

<p align="center">
  <img src="docs/images/hero-studio.jpg" alt="Chromatic Control & Power Telemetry" width="48%" />
  <img src="docs/images/zones-painter.jpg" alt="Multi-Zone Strip Painter" width="48%" />
</p>
<p align="center">
  <img src="docs/images/arduino-mode.jpg" alt="Arduino + HC-05 Mode" width="72%" />
</p>

---

## Hardware & Wiring Guides

> **Safety Note (5V 5A LM25 / Buck Converter):** Always verify your LM25 output reads **5.0 V** before connecting to your microcontroller or LED strip. Never connect external 5 V to `VIN`/`5V` while USB is plugged into your laptop—power the board from USB while testing, and share a **common `GND`** between the LM25, LED strip, and board.

### Option A — ESP32 Firmware (`firmware/lumina_esp32/lumina_esp32.ino`, v2.1.0)
Built on ESP-IDF 5's zero-copy hardware **RMT TX driver** for up to **400 WS2812B LEDs** at 50 FPS with Wi-Fi auto-connect, `lumina.local` mDNS, UDP port `4210` discovery, BLE GATT (`Lumina-ESP32`), MQTT Cloud Relay, and 2s-debounced NVS flash persistence.

| Connection | From | To | Notes |
|---|---|---|---|
| **Data (`DIN`)** | ESP32 **`GPIO 16`** | Strip **Green (`DIN`)** | Input end (arrows pointing away from wire); optional 330–470 Ω series resistor |
| **Ground (`GND`)** | ESP32 **`GND`** + LM25 **`OUT-`** | Strip **White (`GND`)** | Common ground is required |
| **Power (`+5V`)** | LM25 **`OUT+` (5.0V)** | Strip **Red (`+5V`)** | Wire LM25 `OUT+` to ESP32 `VIN` only when running standalone without USB |

### Option B — Arduino Uno + HC-05 (`firmware/lumina_uno/lumina_uno.ino`, v1.0.0)
Zero-heap SRAM design driving **350 WS2812B LEDs** (defaults to **solid white** on boot with a smart **4000 mA** limiter) controllable via **HC-05 (CSR BC417)** Bluetooth Classic at `9600` baud or USB Serial at `115200` baud.

| Component | Pin | Connect To | Notes |
|---|---|---|---|
| **WS2812B Strip** | `DIN` (Green) | Arduino **`D6`** | Optional 330–470 Ω series resistor |
| **WS2812B Strip** | `GND` (White) | LM25 **`OUT-`** + Arduino **`GND`** | Common ground required |
| **WS2812B Strip** | `+5V` (Red) | LM25 **`OUT+` (5.0V)** | Keep Uno powered via USB/charger while testing |
| **HC-05 (`BC417`)** | `VCC` / `GND` | Arduino **`5V`** / **`GND`** | Default pairing PIN: `1234` or `0000` |
| **HC-05 (`BC417`)** | `TXD` / `RXD` | Arduino **`D10`** / **`D11`** | Recommended `1 kΩ` / `2 kΩ` voltage divider on `D11 -> RXD` |

---

## Repository Structure

```text
lumina-lighting/
├── app/                         # React 19 + TypeScript + Vite + Capacitor + Electron app (v2.2.0)
│   ├── android/                 # Capacitor Android project + custom BluetoothClassicPlugin.java (HC-05 SPP)
│   ├── electron/                # Windows Desktop wrapper + native UDP discovery + PowerShell COM bridge
│   └── src/                     # UI components, voice parser, automation engine, Wi-Fi/Cloud/BLE/Serial transport
├── firmware/
│   ├── lumina_esp32/            # ESP32 v2.1.0 firmware (Wi-Fi + MQTT Cloud + BLE + UDP + RMT 400 LEDs)
│   └── lumina_uno/              # Arduino Uno + HC-05 v1.0.0 firmware (350 LEDs default white)
├── releases/                    # Prebuilt Android APK, Windows portable EXE & promo showcase video
├── docs/images/                 # README showcase screenshots
├── PROTOCOL.md                  # Shared HTTP / BLE / MQTT v2.0 protocol specification
└── README.md
```

---

## Building from Source

### 1. App (Web, Windows Desktop & Android APK)
```bash
cd app
npm install
npm run dev                  # Start Vite dev server
npm run build                # Build production web bundle into dist/
npx cap sync android         # Sync web assets & plugins to Android project
```

- **Build Android Debug APK:**
  ```bash
  cd app/android
  ./gradlew assembleDebug    # Output: app/android/app/build/outputs/apk/debug/app-debug.apk
  ```
- **Build Windows Portable Executable:**
  ```bash
  cd app
  npm run build
  npx electron-builder --win portable
  ```

### 2. Flashing Firmware (`arduino-cli`)
- **ESP32 (4 MB Flash, `huge_app` partition):**
  ```bash
  arduino-cli lib install "ArduinoJson" "PubSubClient"
  arduino-cli compile --fqbn esp32:esp32:esp32:PartitionScheme=huge_app,UploadSpeed=115200 --upload -p COM3 firmware/lumina_esp32
  ```
- **Arduino Uno + HC-05:**
  ```bash
  arduino-cli lib install "Adafruit NeoPixel"
  arduino-cli compile --fqbn arduino:avr:uno --upload -p COM4 firmware/lumina_uno
  ```

---

## License

Open-source under the MIT License — built for makers, home automation, and architectural RGB lighting.
