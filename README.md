# Lumina — Cross-Platform Smart RGB Lighting Controller

Voice-assisted smart home lighting platform supporting both **ESP32 (Wi-Fi + Cloud Anywhere + BLE)** and **Arduino Uno + HC-05 Bluetooth Classic / USB Serial** controllers for WS2812B addressable LED strips (100–400 LEDs).

## Project Structure

- `firmware/lumina_esp32/` — **ESP32 v2.1.0** firmware (zero-copy ESP-IDF RMT driver for up to 400 WS2812B LEDs on GPIO 16, Wi-Fi auto-connect, HTTP REST + CORS/PNA, UDP port `4210` LAN auto-discovery, BLE GATT, MQTT Cloud Relay for remote control from anywhere, autonomous multi-step scripts, NVS persistence)
- `firmware/lumina_uno/` — **Arduino Uno + HC-05 (CSR BC417) v1.0.0** firmware (350 WS2812B LEDs on `D6` defaulting to solid white with 4000 mA power protection, 12 effects, multi-zone segments, HC-05 Bluetooth on `D10`/`D11` @ 9600 baud + USB Serial @ 115200 baud)
- `app/` — **Lumina v2.2.0** React + TypeScript + Vite + Capacitor (Android APK) + Electron (Windows Desktop) application
- `PROTOCOL.md` — Shared HTTP / BLE / MQTT protocol specification

## Key Features

- **Dual Hardware Modes:** Switch cleanly between **ESP32 Mode** (`Wi-Fi`, `Anywhere Cloud`, `BLE`) and **Arduino Bluetooth Mode** (`HC-05 Bluetooth Classic SPP`, `Arduino USB Serial`)
- **Voice Assistant:** Natural-language voice commands for colors, brightness, effects, automation scripts, and LED counts
- **12 Lighting Engines & Multi-Zone Painter:** Solid, Rainbow, Breathe, Chase, Fire, Aurora, Sunset, Ocean, Comet, Sparkle, Strobe, and custom multi-zone strip painting
- **Automation Script Studio:** Pre-built & customizable multi-step lighting routines (Movie Night, Morning Wake-Up, Deep Focus, Sunset Unwind, Party Pulse, Night Guard)
- **Wi-Fi QR Code Scanner & Remote Pairing:** Scan standard `WIFI:` QR codes or nearby 2.4 GHz networks to provision ESP32 Wi-Fi, and pair devices for remote internet control via MQTT/WSS

## Development

```bash
cd app
npm install
npm run dev            # Web dev server
npm run build          # Production build
npx cap sync android   # Sync Android Capacitor project
```
