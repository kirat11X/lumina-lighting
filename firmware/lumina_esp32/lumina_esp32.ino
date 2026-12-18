/*
 * Lumina Smart Lighting Firmware v2.1.0
 * Target: ESP32-D0WDQ6 (4 MB Flash, PartitionScheme=huge_app)
 * LED Strip: WS2812B on GPIO 16, up to 400 LEDs (300 default), smart current limiting
 * Connectivity: Wi-Fi STA + Scan + UDP LAN Discovery + mDNS (lumina.local)
 *               + Fallback SoftAP + HTTP REST (PNA CORS) + BLE GATT + MQTT Cloud Relay
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <PubSubClient.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <driver/rmt_tx.h>
#include <esp_bt.h>
#include <esp_mac.h>
#include <math.h>

// ============================================================================
// Hardware & Protocol Constants
// ============================================================================
#define FIRMWARE_VERSION     "2.1.0"
#define DEVICE_NAME          "Lumina"
#define DEVICE_MODEL         "ESP32-D0WDQ6"
#define MDNS_HOSTNAME        "lumina"

#define LED_PIN              16
#define MAX_LEDS             400
#define DEFAULT_NUM_LEDS     300
#define DEFAULT_MAX_MA       4500

#define DEFAULT_WIFI_SSID    "TP-LINK_994E"
#define DEFAULT_WIFI_PASS    "34305027"
#define FALLBACK_AP_SSID     "Lumina-Setup"
#define FALLBACK_AP_PASS     "lumina1234"

#define DEFAULT_CLOUD_BROKER "broker.emqx.io"
#define DEFAULT_CLOUD_PORT   1883
#define DEFAULT_CLOUD_WSS    "wss://broker.emqx.io:8084/mqtt"

#define BLE_DEVICE_NAME      "Lumina-ESP32"
#define BLE_SERVICE_UUID     "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
#define BLE_CMD_CHAR_UUID    "beb5483e-36e1-4688-b7f5-ea07361b26a8"
#define BLE_STATE_CHAR_UUID  "beb5483e-36e1-4688-b7f5-ea07361b26a9"

#define MAX_SEGMENTS         16
#define MAX_SCRIPT_STEPS     12
#define FRAME_INTERVAL_MS    20     // ~50 FPS
#define NVS_DEBOUNCE_MS      2000
#define WIFI_AP_FALLBACK_MS  25000
#define WIFI_RETRY_MS        30000
#define MQTT_RETRY_MS        5000
#define MQTT_STATE_MIN_MS    150
#define MQTT_BUFFER_SIZE     2048
#define MQTT_QUEUE_SIZE      4
#define MAX_WIFI_SCAN_NETS   20
#define UDP_DISCOVERY_PORT   4210

// ============================================================================
// Data Structures
// ============================================================================
struct RgbStop {
  uint8_t r;
  uint8_t g;
  uint8_t b;
};

struct ScannedNetwork {
  char ssid[33];
  int32_t rssi;
  bool secure;
  int32_t channel;
};

struct Segment {
  uint16_t start;
  uint16_t end;
  uint8_t r;
  uint8_t g;
  uint8_t b;
};

struct LightState {
  bool on;
  uint8_t brightness;
  uint8_t r;
  uint8_t g;
  uint8_t b;
  String effect;
  uint8_t speed;      // 1..100
  uint8_t intensity;  // 1..100
  uint16_t numLeds;   // 1..300
  String rgbOrder;    // "GRB" or "RGB"
  uint16_t maxMa;     // 500..10000
  String activeScript;
  uint8_t segmentCount;
  Segment segments[MAX_SEGMENTS];
};

struct ScriptStep {
  uint32_t durationMs;
  bool hasOn;
  bool on;
  bool hasEffect;
  String effect;
  bool hasColor;
  uint8_t r;
  uint8_t g;
  uint8_t b;
  bool hasBrightness;
  uint8_t brightness;
  bool hasSpeed;
  uint8_t speed;
  bool hasIntensity;
  uint8_t intensity;
};

struct ScriptEngine {
  bool active;
  String name;
  bool loop;
  uint8_t stepCount;
  uint8_t currentStep;
  uint32_t stepStartMs;
  ScriptStep steps[MAX_SCRIPT_STEPS];
};

// ============================================================================
// Globals
// ============================================================================
WebServer server(80);
WiFiUDP discoveryUdp;
Preferences prefs;
WiFiClient mqttWifiClient;
PubSubClient mqttClient(mqttWifiClient);

// Zero-copy ESP-IDF 5 RMT TX bytes-encoder WS2812B driver (0 B RMT symbol heap!)
rmt_channel_handle_t ledRmtChan = nullptr;
rmt_encoder_handle_t ledBytesEnc = nullptr;
uint8_t txBuf[MAX_LEDS * 3];

LightState state;
ScriptEngine scriptEngine;

// Pixel working buffer (pre-brightness, pre-power-limit)
uint8_t pixelBuf[MAX_LEDS][3];
// Effect auxiliary buffers
uint8_t heatBuf[MAX_LEDS];
uint8_t sparkleBuf[MAX_LEDS];
uint8_t sparkleHue[MAX_LEDS];

// Animation timing
uint32_t lastFrameMs = 0;
float animPhase = 0.0f;
uint32_t lastFireStepMs = 0;
uint32_t lastSparkleSpawnMs = 0;
float cometPos = 0.0f;
int8_t cometDir = 1;
uint16_t lastEstMa = 0;
float lastPowerScale = 1.0f;

// NVS debounced persistence
bool nvsDirty = false;
uint32_t nvsDirtySinceMs = 0;

// Wi-Fi state management
String wifiSsid = DEFAULT_WIFI_SSID;
String wifiPass = DEFAULT_WIFI_PASS;
bool wifiConnected = false;
bool mdnsStarted = false;
bool udpDiscoveryStarted = false;
bool fallbackApActive = false;
uint32_t wifiBootMs = 0;
uint32_t lastWifiRetryMs = 0;
bool wifiReconnectPending = false;
uint32_t wifiReconnectAtMs = 0;

// BLE state & thread-safe command queue
BLEServer* pBleServer = nullptr;
BLECharacteristic* pCmdChar = nullptr;
BLECharacteristic* pStateChar = nullptr;
volatile bool bleClientConnected = false;
volatile bool bleNeedsRestartAdv = false;
uint32_t bleDisconnectMs = 0;
bool bleNotifyDirty = false;
uint32_t lastBleNotifyMs = 0;

#define BLE_QUEUE_SIZE 4
#define BLE_MAX_CMD_LEN 2048
portMUX_TYPE bleMux = portMUX_INITIALIZER_UNLOCKED;
String bleRxAssemble = "";
String bleCmdQueue[BLE_QUEUE_SIZE];
volatile uint8_t bleQueueHead = 0;
volatile uint8_t bleQueueTail = 0;

// MQTT Cloud Relay config & state
bool cloudEnabled = true;
String cloudBroker = DEFAULT_CLOUD_BROKER;
uint16_t cloudPort = DEFAULT_CLOUD_PORT;
String cloudWssUrl = DEFAULT_CLOUD_WSS;
String cloudKey = "";
String cloudUser = "";
String cloudPass = "";

String mqttTopicCmd = "";
String mqttTopicState = "";
String mqttTopicInfo = "";
String mqttTopicStatus = "";

bool mqttWasConnected = false;
bool mqttReconnectNow = false;
bool mqttReconfigPending = false;
uint32_t mqttReconfigAtMs = 0;
uint32_t lastMqttRetryMs = 0;
bool mqttStateDirty = false;
bool mqttInfoDirty = false;
uint32_t lastMqttStatePubMs = 0;

String mqttCmdQueue[MQTT_QUEUE_SIZE];
uint8_t mqttQueueHead = 0;
uint8_t mqttQueueTail = 0;

// ============================================================================
// Forward Declarations
// ============================================================================
String getMacNoColonsLower();
String generateCloudKey();
void rebuildMqttTopics();
void loadFromNvs();
void saveStateToNvs();
void saveWifiToNvs();
void saveRemoteToNvs();
void markStateDirty(bool persistNvs = true);
void initLedDriver();
void showLedStrip(uint16_t count);
void applyStripConfig(uint16_t oldNumLeds, const String& oldRgbOrder);
void stopScript(bool persistNvs = true);
void applyScriptStep(uint8_t idx);
void updateScriptEngine(uint32_t now);
void renderFrame(uint32_t now, float dtSec);
void pushBufferWithPowerLimit();
String buildStateJson(bool compact = false);
String buildInfoJson();
String buildRemoteJson();
bool applyStateJson(JsonDocument& doc, bool isBle = false);
bool applySegmentsJson(JsonDocument& doc);
bool applyScriptJson(JsonDocument& doc);
bool applyWifiJson(JsonDocument& doc);
bool applyRemoteJson(JsonDocument& doc);
void processJsonCommand(const String& cmd, const char* source);
void notifyBleState(bool force = false);
void processBleQueue();
void initMqtt();
void publishMqttState(bool force = false);
void publishMqttInfo();
void disconnectMqttGracefully();
void manageMqtt(uint32_t now);
void processMqttQueue();
void startUdpDiscoveryIfNeeded();
void stopUdpDiscovery();
void handleUdpDiscovery();

// ============================================================================
// Color & Math Helpers
// ============================================================================
static inline uint8_t clampU8(int v) {
  if (v < 0) return 0;
  if (v > 255) return 255;
  return (uint8_t)v;
}

static inline uint8_t lerpU8(uint8_t a, uint8_t b, float t) {
  if (t <= 0.0f) return a;
  if (t >= 1.0f) return b;
  return (uint8_t)(a + (b - a) * t + 0.5f);
}

void hsvToRgb(float h, float s, float v, uint8_t& r, uint8_t& g, uint8_t& b) {
  h = fmodf(h, 360.0f);
  if (h < 0.0f) h += 360.0f;
  float c = v * s;
  float x = c * (1.0f - fabsf(fmodf(h / 60.0f, 2.0f) - 1.0f));
  float m = v - c;
  float rf = 0, gf = 0, bf = 0;
  if (h < 60.0f)       { rf = c; gf = x; bf = 0; }
  else if (h < 120.0f) { rf = x; gf = c; bf = 0; }
  else if (h < 180.0f) { rf = 0; gf = c; bf = x; }
  else if (h < 240.0f) { rf = 0; gf = x; bf = c; }
  else if (h < 300.0f) { rf = x; gf = 0; bf = c; }
  else                 { rf = c; gf = 0; bf = x; }
  r = clampU8((int)((rf + m) * 255.0f + 0.5f));
  g = clampU8((int)((gf + m) * 255.0f + 0.5f));
  b = clampU8((int)((bf + m) * 255.0f + 0.5f));
}

bool parseHexColor(const String& hexStr, uint8_t& r, uint8_t& g, uint8_t& b) {
  String s = hexStr;
  s.trim();
  if (s.startsWith("#")) s = s.substring(1);
  if (s.length() != 6) return false;
  char* endPtr = nullptr;
  long val = strtol(s.c_str(), &endPtr, 16);
  if (endPtr == nullptr || *endPtr != '\0') return false;
  r = (val >> 16) & 0xFF;
  g = (val >> 8) & 0xFF;
  b = val & 0xFF;
  return true;
}

bool isValidEffect(const String& eff) {
  return eff == "solid" || eff == "rainbow" || eff == "breathe" ||
         eff == "chase" || eff == "fire" || eff == "aurora" ||
         eff == "sunset" || eff == "ocean" || eff == "comet" ||
         eff == "sparkle" || eff == "strobe" || eff == "segments";
}

// Smooth palette sampler across N RGB stops (t in [0, 1])
void samplePalette(const RgbStop* stops, uint8_t count, float t, uint8_t& r, uint8_t& g, uint8_t& b) {
  if (t <= 0.0f) { r = stops[0].r; g = stops[0].g; b = stops[0].b; return; }
  if (t >= 1.0f) { r = stops[count - 1].r; g = stops[count - 1].g; b = stops[count - 1].b; return; }
  float scaled = t * (count - 1);
  int idx = (int)scaled;
  if (idx >= count - 1) idx = count - 2;
  float frac = scaled - idx;
  // Smoothstep easing for buttery palette transitions
  float s = frac * frac * (3.0f - 2.0f * frac);
  r = lerpU8(stops[idx].r, stops[idx + 1].r, s);
  g = lerpU8(stops[idx].g, stops[idx + 1].g, s);
  b = lerpU8(stops[idx].b, stops[idx + 1].b, s);
}

// ============================================================================
// BLE Callbacks (Lightweight, Thread-Safe, Zero NeoPixel/NVS Calls)
// ============================================================================
void enqueueBleCmd(const String& cmd) {
  uint8_t nextHead = (bleQueueHead + 1) % BLE_QUEUE_SIZE;
  if (nextHead != bleQueueTail) {
    bleCmdQueue[bleQueueHead] = cmd;
    bleQueueHead = nextHead;
  }
}

class LuminaServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) override {
    bleClientConnected = true;
    bleNeedsRestartAdv = false;
  }
  void onDisconnect(BLEServer* pServer) override {
    bleClientConnected = false;
    bleDisconnectMs = millis();
    bleNeedsRestartAdv = true;
    portENTER_CRITICAL(&bleMux);
    bleRxAssemble = "";
    portEXIT_CRITICAL(&bleMux);
  }
};

class LuminaCmdCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    String chunk = pCharacteristic->getValue();
    if (chunk.length() == 0) return;

    portENTER_CRITICAL(&bleMux);
    for (size_t i = 0; i < chunk.length(); i++) {
      char c = chunk.charAt(i);
      if (c == '\n') {
        String completed = bleRxAssemble;
        bleRxAssemble = "";
        completed.trim();
        if (completed.length() > 0) {
          enqueueBleCmd(completed);
        }
      } else {
        if (bleRxAssemble.length() < BLE_MAX_CMD_LEN) {
          bleRxAssemble += c;
        } else {
          // Overflow protection: reset buffer
          bleRxAssemble = "";
        }
      }
    }

    // Also accept single-packet complete JSON without trailing newline
    String trimmed = bleRxAssemble;
    trimmed.trim();
    if (trimmed.length() >= 2 && trimmed.startsWith("{") && trimmed.endsWith("}")) {
      int depth = 0;
      bool inStr = false;
      bool escaped = false;
      bool balanced = true;
      for (size_t i = 0; i < trimmed.length(); i++) {
        char c = trimmed.charAt(i);
        if (escaped) { escaped = false; continue; }
        if (c == '\\' && inStr) { escaped = true; continue; }
        if (c == '"') { inStr = !inStr; continue; }
        if (!inStr) {
          if (c == '{') depth++;
          else if (c == '}') {
            depth--;
            if (depth < 0) { balanced = false; break; }
          }
        }
      }
      if (balanced && depth == 0 && !inStr) {
        enqueueBleCmd(trimmed);
        bleRxAssemble = "";
      }
    }
    portEXIT_CRITICAL(&bleMux);
  }
};

void initBle() {
  esp_bt_controller_mem_release(ESP_BT_MODE_CLASSIC_BT);
  BLEDevice::init(BLE_DEVICE_NAME);
  BLEDevice::setMTU(256);

  pBleServer = BLEDevice::createServer();
  pBleServer->setCallbacks(new LuminaServerCallbacks());

  BLEService* pService = pBleServer->createService(BLE_SERVICE_UUID);

  pCmdChar = pService->createCharacteristic(
    BLE_CMD_CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
  );
  pCmdChar->setCallbacks(new LuminaCmdCallbacks());

  pStateChar = pService->createCharacteristic(
    BLE_STATE_CHAR_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pStateChar->addDescriptor(new BLE2902());

  String initSnap = buildStateJson(true);
  pStateChar->setValue((uint8_t*)initSnap.c_str(), initSnap.length());

  pService->start();

  BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(BLE_SERVICE_UUID);
  pAdvertising->setScanResponse(true);
  pAdvertising->setMinPreferred(0x06);
  pAdvertising->setMaxPreferred(0x12);
  BLEDevice::startAdvertising();
  Serial.println("[BLE] Advertising as " BLE_DEVICE_NAME);
}

void notifyBleState(bool force) {
  if (!pStateChar) return;
  uint32_t now = millis();
  if (!force && (now - lastBleNotifyMs < 80)) {
    bleNotifyDirty = true;
    return;
  }
  String snap = buildStateJson(true);
  pStateChar->setValue((uint8_t*)snap.c_str(), snap.length());
  if (bleClientConnected) {
    pStateChar->notify();
  }
  lastBleNotifyMs = now;
  bleNotifyDirty = false;
}

void processJsonCommand(const String& cmd, const char* source) {
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, cmd);
  if (err) {
    Serial.printf("[%s] JSON parse error: %s\n", source, err.c_str());
    return;
  }

  String cmdType = doc["cmd"] | "";
  cmdType.toLowerCase();

  if (cmdType == "sync") {
    notifyBleState(true);
    publishMqttState(true);
    publishMqttInfo();
  } else if (cmdType == "remote") {
    applyRemoteJson(doc);
  } else if (cmdType == "segments" || (!doc["segments"].isNull() && doc["steps"].isNull())) {
    applySegmentsJson(doc);
  } else if (cmdType == "script" || !doc["steps"].isNull() || !doc["stop"].isNull()) {
    applyScriptJson(doc);
  } else if (cmdType == "wifi" || !doc["ssid"].isNull()) {
    applyWifiJson(doc);
  } else {
    applyStateJson(doc, true);
  }
}

void processBleQueue() {
  while (true) {
    String cmd = "";
    bool hasCmd = false;
    portENTER_CRITICAL(&bleMux);
    if (bleQueueTail != bleQueueHead) {
      cmd = bleCmdQueue[bleQueueTail];
      bleCmdQueue[bleQueueTail] = "";
      bleQueueTail = (bleQueueTail + 1) % BLE_QUEUE_SIZE;
      hasCmd = true;
    }
    portEXIT_CRITICAL(&bleMux);

    if (!hasCmd) break;
    processJsonCommand(cmd, "BLE");
  }
}

// ============================================================================
// MQTT Cloud Relay (Control From Anywhere)
// ============================================================================
String getMacNoColonsLower() {
  uint8_t mac[6] = {0};
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char buf[13];
  snprintf(buf, sizeof(buf), "%02x%02x%02x%02x%02x%02x",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return String(buf);
}

String generateCloudKey() {
  uint32_t rnd = esp_random() & 0xFFFFFFUL;
  char hex6[7];
  snprintf(hex6, sizeof(hex6), "%06lx", (unsigned long)rnd);
  return "lumina-" + getMacNoColonsLower() + "-" + String(hex6);
}

void rebuildMqttTopics() {
  String base = "lumina/v1/" + cloudKey;
  mqttTopicCmd    = base + "/cmd";
  mqttTopicState  = base + "/state";
  mqttTopicInfo   = base + "/info";
  mqttTopicStatus = base + "/status";
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  (void)topic;
  if (length == 0 || length > MQTT_BUFFER_SIZE) return;

  String msg;
  msg.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) {
    msg += (char)payload[i];
  }
  msg.trim();
  if (msg.length() == 0) return;

  uint8_t nextHead = (mqttQueueHead + 1) % MQTT_QUEUE_SIZE;
  if (nextHead != mqttQueueTail) {
    mqttCmdQueue[mqttQueueHead] = msg;
    mqttQueueHead = nextHead;
  }
}

void initMqtt() {
  rebuildMqttTopics();
  mqttClient.setBufferSize(MQTT_BUFFER_SIZE);
  mqttClient.setKeepAlive(30);
  mqttClient.setSocketTimeout(2);
  mqttClient.setCallback(onMqttMessage);
  if (cloudBroker.length() > 0) {
    mqttClient.setServer(cloudBroker.c_str(), cloudPort);
  }
  mqttReconnectNow = true;
}

void publishMqttState(bool force) {
  if (!mqttClient.connected()) return;
  uint32_t now = millis();
  if (!force && (now - lastMqttStatePubMs < MQTT_STATE_MIN_MS)) {
    mqttStateDirty = true;
    return;
  }
  String payload = buildStateJson(false);
  if (mqttClient.publish(mqttTopicState.c_str(), payload.c_str(), true)) {
    lastMqttStatePubMs = now;
    mqttStateDirty = false;
  }
}

void publishMqttInfo() {
  if (!mqttClient.connected()) return;
  String payload = buildInfoJson();
  if (mqttClient.publish(mqttTopicInfo.c_str(), payload.c_str(), true)) {
    mqttInfoDirty = false;
  }
}

void disconnectMqttGracefully() {
  if (mqttClient.connected()) {
    mqttClient.publish(mqttTopicStatus.c_str(), "offline", true);
    mqttClient.loop();
    mqttClient.disconnect();
  }
  mqttWasConnected = false;
}

void processMqttQueue() {
  while (mqttQueueTail != mqttQueueHead) {
    String cmd = mqttCmdQueue[mqttQueueTail];
    mqttCmdQueue[mqttQueueTail] = "";
    mqttQueueTail = (mqttQueueTail + 1) % MQTT_QUEUE_SIZE;
    processJsonCommand(cmd, "MQTT");
  }
}

void manageMqtt(uint32_t now) {
  // Handle deferred reconfigure from HTTP /api/remote so response finishes cleanly first
  if (mqttReconfigPending && now >= mqttReconfigAtMs) {
    mqttReconfigPending = false;
    disconnectMqttGracefully();
    rebuildMqttTopics();
    if (cloudBroker.length() > 0) {
      mqttClient.setServer(cloudBroker.c_str(), cloudPort);
    }
    mqttReconnectNow = cloudEnabled;
    lastMqttRetryMs = 0;
  }

  if (!cloudEnabled || !wifiConnected || cloudBroker.length() == 0) {
    if (mqttClient.connected()) {
      disconnectMqttGracefully();
    }
    return;
  }

  if (mqttClient.connected()) {
    mqttClient.loop();
    if (mqttInfoDirty) {
      publishMqttInfo();
    }
    if (mqttStateDirty && (now - lastMqttStatePubMs >= MQTT_STATE_MIN_MS)) {
      publishMqttState(true);
    }
    return;
  }

  if (mqttWasConnected) {
    mqttWasConnected = false;
    Serial.println("[MQTT] Disconnected; will retry in 5s");
    lastMqttRetryMs = now;
  }

  if (!mqttReconnectNow && (now - lastMqttRetryMs < MQTT_RETRY_MS)) {
    return;
  }

  mqttReconnectNow = false;
  lastMqttRetryMs = now;

  mqttClient.setServer(cloudBroker.c_str(), cloudPort);
  String clientId = "lumina-esp32-" + getMacNoColonsLower();
  const char* userPtr = cloudUser.length() > 0 ? cloudUser.c_str() : nullptr;
  const char* passPtr = cloudUser.length() > 0 ? cloudPass.c_str() : nullptr;

  Serial.printf("[MQTT] Connecting to %s:%u (key: %s)...\n",
                cloudBroker.c_str(), cloudPort, cloudKey.c_str());

  bool ok = mqttClient.connect(
    clientId.c_str(),
    userPtr,
    passPtr,
    mqttTopicStatus.c_str(),
    0,
    true,
    "offline"
  );

  if (ok) {
    mqttWasConnected = true;
    mqttClient.publish(mqttTopicStatus.c_str(), "online", true);
    mqttClient.subscribe(mqttTopicCmd.c_str());
    publishMqttState(true);
    publishMqttInfo();
    Serial.printf("[MQTT] Connected! Subscribed: %s (heap=%u)\n",
                  mqttTopicCmd.c_str(), ESP.getFreeHeap());
  } else {
    Serial.printf("[MQTT] Connect failed (rc=%d); retry in 5s\n", mqttClient.state());
  }
}

// ============================================================================
// NVS Persistence
// ============================================================================
void initDefaultState() {
  state.on = true;
  state.brightness = 160;
  state.r = 0;
  state.g = 255;
  state.b = 0;
  state.effect = "solid";
  state.speed = 50;
  state.intensity = 60;
  state.numLeds = DEFAULT_NUM_LEDS;
  state.rgbOrder = "GRB";
  state.maxMa = DEFAULT_MAX_MA;
  state.activeScript = "";
  state.segmentCount = 1;
  state.segments[0] = { 0, (uint16_t)(DEFAULT_NUM_LEDS - 1), 0, 255, 0 };

  scriptEngine.active = false;
  scriptEngine.name = "";
  scriptEngine.loop = false;
  scriptEngine.stepCount = 0;
  scriptEngine.currentStep = 0;
}

void loadFromNvs() {
  initDefaultState();
  prefs.begin("lumina", false);

  if (prefs.isKey("init")) {
    state.on = prefs.getBool("on", true);
    state.brightness = prefs.getUChar("bri", 160);
    state.r = prefs.getUChar("r", 0);
    state.g = prefs.getUChar("g", 255);
    state.b = prefs.getUChar("b", 0);
    String eff = prefs.getString("eff", "solid");
    state.effect = isValidEffect(eff) ? eff : "solid";
    state.speed = constrain(prefs.getUChar("spd", 50), 1, 100);
    state.intensity = constrain(prefs.getUChar("int", 60), 1, 100);
    state.numLeds = constrain(prefs.getUShort("nleds", DEFAULT_NUM_LEDS), 1, MAX_LEDS);
    String ord = prefs.getString("ord", "GRB");
    state.rgbOrder = (ord == "RGB") ? "RGB" : "GRB";
    state.maxMa = constrain(prefs.getUShort("maxma", DEFAULT_MAX_MA), 500, 10000);

    uint8_t sc = prefs.getUChar("segCnt", 0);
    if (sc >= 1 && sc <= MAX_SEGMENTS) {
      size_t len = prefs.getBytesLength("segBlob");
      if (len == sc * sizeof(Segment)) {
        prefs.getBytes("segBlob", state.segments, len);
        state.segmentCount = sc;
      }
    }
  } else {
    // Seed fresh NVS with defaults
    prefs.putBool("init", true);
    prefs.putBool("on", state.on);
    prefs.putUChar("bri", state.brightness);
    prefs.putUChar("r", state.r);
    prefs.putUChar("g", state.g);
    prefs.putUChar("b", state.b);
    prefs.putString("eff", state.effect);
    prefs.putUChar("spd", state.speed);
    prefs.putUChar("int", state.intensity);
    prefs.putUShort("nleds", state.numLeds);
    prefs.putString("ord", state.rgbOrder);
    prefs.putUShort("maxma", state.maxMa);
    prefs.putUChar("segCnt", state.segmentCount);
    prefs.putBytes("segBlob", state.segments, state.segmentCount * sizeof(Segment));
  }

  if (prefs.isKey("ssid")) {
    wifiSsid = prefs.getString("ssid", DEFAULT_WIFI_SSID);
    wifiPass = prefs.getString("pass", DEFAULT_WIFI_PASS);
    if (wifiSsid.length() == 0) {
      wifiSsid = DEFAULT_WIFI_SSID;
      wifiPass = DEFAULT_WIFI_PASS;
    }
  } else {
    wifiSsid = DEFAULT_WIFI_SSID;
    wifiPass = DEFAULT_WIFI_PASS;
    prefs.putString("ssid", wifiSsid);
    prefs.putString("pass", wifiPass);
  }

  // Cloud Relay (MQTT) persisted configuration
  if (prefs.isKey("cKey")) {
    cloudEnabled = prefs.getBool("cEn", true);
    cloudBroker  = prefs.getString("cBrk", DEFAULT_CLOUD_BROKER);
    cloudPort    = prefs.getUShort("cPrt", DEFAULT_CLOUD_PORT);
    cloudWssUrl  = prefs.getString("cWss", DEFAULT_CLOUD_WSS);
    cloudKey     = prefs.getString("cKey", "");
    cloudUser    = prefs.getString("cUsr", "");
    cloudPass    = prefs.getString("cPwd", "");
    if (cloudBroker.length() == 0) cloudBroker = DEFAULT_CLOUD_BROKER;
    if (cloudPort == 0) cloudPort = DEFAULT_CLOUD_PORT;
    if (cloudWssUrl.length() == 0) cloudWssUrl = DEFAULT_CLOUD_WSS;
    if (cloudKey.length() == 0) {
      cloudKey = generateCloudKey();
      prefs.putString("cKey", cloudKey);
    }
  } else {
    cloudEnabled = true;
    cloudBroker  = DEFAULT_CLOUD_BROKER;
    cloudPort    = DEFAULT_CLOUD_PORT;
    cloudWssUrl  = DEFAULT_CLOUD_WSS;
    cloudKey     = generateCloudKey();
    cloudUser    = "";
    cloudPass    = "";
    prefs.putBool("cEn", cloudEnabled);
    prefs.putString("cBrk", cloudBroker);
    prefs.putUShort("cPrt", cloudPort);
    prefs.putString("cWss", cloudWssUrl);
    prefs.putString("cKey", cloudKey);
    prefs.putString("cUsr", cloudUser);
    prefs.putString("cPwd", cloudPass);
  }

  prefs.end();
}

void saveStateToNvs() {
  prefs.begin("lumina", false);
  prefs.putBool("init", true);
  prefs.putBool("on", state.on);
  prefs.putUChar("bri", state.brightness);
  prefs.putUChar("r", state.r);
  prefs.putUChar("g", state.g);
  prefs.putUChar("b", state.b);
  prefs.putString("eff", state.effect);
  prefs.putUChar("spd", state.speed);
  prefs.putUChar("int", state.intensity);
  prefs.putUShort("nleds", state.numLeds);
  prefs.putString("ord", state.rgbOrder);
  prefs.putUShort("maxma", state.maxMa);
  prefs.putUChar("segCnt", state.segmentCount);
  prefs.putBytes("segBlob", state.segments, state.segmentCount * sizeof(Segment));
  prefs.end();
  nvsDirty = false;
  Serial.println("[NVS] State saved");
}

void saveWifiToNvs() {
  prefs.begin("lumina", false);
  prefs.putString("ssid", wifiSsid);
  prefs.putString("pass", wifiPass);
  prefs.end();
  Serial.printf("[NVS] Wi-Fi credentials saved (SSID: %s)\n", wifiSsid.c_str());
}

void saveRemoteToNvs() {
  prefs.begin("lumina", false);
  prefs.putBool("cEn", cloudEnabled);
  prefs.putString("cBrk", cloudBroker);
  prefs.putUShort("cPrt", cloudPort);
  prefs.putString("cWss", cloudWssUrl);
  prefs.putString("cKey", cloudKey);
  prefs.putString("cUsr", cloudUser);
  prefs.putString("cPwd", cloudPass);
  prefs.end();
  Serial.printf("[NVS] Remote config saved (enabled=%d, broker=%s:%u, key=%s)\n",
                cloudEnabled ? 1 : 0, cloudBroker.c_str(), cloudPort, cloudKey.c_str());
}

void markStateDirty(bool persistNvs) {
  if (persistNvs) {
    nvsDirty = true;
    nvsDirtySinceMs = millis();
  }
  bleNotifyDirty = true;
  mqttStateDirty = true;
}

// ============================================================================
// Strip Configuration, Zero-Copy RMT WS2812B Driver & Smart Power Limiter
// ============================================================================
void initLedDriver() {
  rmt_tx_channel_config_t txCfg = {};
  txCfg.gpio_num = (gpio_num_t)LED_PIN;
  txCfg.clk_src = RMT_CLK_SRC_DEFAULT;
  txCfg.resolution_hz = 10000000; // 10 MHz (100 ns per tick)
  txCfg.mem_block_symbols = 64;   // Hardware RMT SRAM ping-pong, zero heap buffer!
  txCfg.trans_queue_depth = 4;

  esp_err_t err = rmt_new_tx_channel(&txCfg, &ledRmtChan);
  if (err != ESP_OK) {
    Serial.printf("[LED] rmt_new_tx_channel failed: %d\n", (int)err);
    return;
  }

  rmt_bytes_encoder_config_t encCfg = {};
  // WS2812B 800 kHz timing at 10 MHz: 0 = 400ns H / 800ns L, 1 = 800ns H / 400ns L
  encCfg.bit0.level0 = 1;
  encCfg.bit0.duration0 = 4;
  encCfg.bit0.level1 = 0;
  encCfg.bit0.duration1 = 8;
  encCfg.bit1.level0 = 1;
  encCfg.bit1.duration0 = 8;
  encCfg.bit1.level1 = 0;
  encCfg.bit1.duration1 = 4;
  encCfg.flags.msb_first = 1;

  err = rmt_new_bytes_encoder(&encCfg, &ledBytesEnc);
  if (err != ESP_OK) {
    Serial.printf("[LED] rmt_new_bytes_encoder failed: %d\n", (int)err);
    return;
  }
  rmt_enable(ledRmtChan);
}

void showLedStrip(uint16_t count) {
  if (!ledRmtChan || !ledBytesEnc || count == 0) return;
  if (count > MAX_LEDS) count = MAX_LEDS;
  rmt_transmit_config_t xferCfg = {};
  xferCfg.loop_count = 0;
  xferCfg.flags.eot_level = 0;
  if (rmt_transmit(ledRmtChan, ledBytesEnc, txBuf, count * 3, &xferCfg) == ESP_OK) {
    rmt_tx_wait_all_done(ledRmtChan, 100);
  }
}

void applyStripConfig(uint16_t oldNumLeds, const String& oldRgbOrder) {
  (void)oldRgbOrder;
  if (state.numLeds < oldNumLeds) {
    // Turn off removed trailing LEDs immediately
    for (uint16_t i = state.numLeds; i < oldNumLeds; i++) {
      txBuf[i * 3 + 0] = 0;
      txBuf[i * 3 + 1] = 0;
      txBuf[i * 3 + 2] = 0;
    }
    showLedStrip(oldNumLeds);
  }
}

void pushBufferWithPowerLimit() {
  const uint16_t n = state.numLeds;
  const uint8_t bri = state.on ? state.brightness : 0;
  const bool isRgb = (state.rgbOrder == "RGB");

  if (bri == 0) {
    memset(txBuf, 0, n * 3);
    lastEstMa = 0;
    lastPowerScale = 1.0f;
    showLedStrip(n);
    return;
  }

  // First pass: estimate total current draw after user brightness
  // 20 mA per channel at 255 -> 60 mA per full-white WS2812B LED
  uint32_t channelSum = 0;
  for (uint16_t i = 0; i < n; i++) {
    uint16_t r = ((uint16_t)pixelBuf[i][0] * bri) / 255;
    uint16_t g = ((uint16_t)pixelBuf[i][1] * bri) / 255;
    uint16_t b = ((uint16_t)pixelBuf[i][2] * bri) / 255;
    channelSum += (r + g + b);
  }

  uint32_t estMa = (channelSum * 20UL) / 255UL;
  float targetScale = 1.0f;
  if (estMa > state.maxMa && estMa > 0) {
    targetScale = (float)state.maxMa / (float)estMa;
  }

  // Smooth upward recovery, instant downward clamping for strict supply protection
  if (targetScale < lastPowerScale) {
    lastPowerScale = targetScale;
  } else {
    lastPowerScale = lastPowerScale + (targetScale - lastPowerScale) * 0.25f;
    if (lastPowerScale > targetScale) lastPowerScale = targetScale;
  }

  const float effectiveScale = (bri / 255.0f) * lastPowerScale;
  lastEstMa = (uint16_t)(estMa * lastPowerScale);

  for (uint16_t i = 0; i < n; i++) {
    uint8_t r = (uint8_t)(pixelBuf[i][0] * effectiveScale + 0.5f);
    uint8_t g = (uint8_t)(pixelBuf[i][1] * effectiveScale + 0.5f);
    uint8_t b = (uint8_t)(pixelBuf[i][2] * effectiveScale + 0.5f);
    if (isRgb) {
      txBuf[i * 3 + 0] = r;
      txBuf[i * 3 + 1] = g;
      txBuf[i * 3 + 2] = b;
    } else {
      txBuf[i * 3 + 0] = g;
      txBuf[i * 3 + 1] = r;
      txBuf[i * 3 + 2] = b;
    }
  }
  showLedStrip(n);
}

// ============================================================================
// 12 Smooth Non-Blocking Effects
// ============================================================================
void effectSolid() {
  for (uint16_t i = 0; i < state.numLeds; i++) {
    pixelBuf[i][0] = state.r;
    pixelBuf[i][1] = state.g;
    pixelBuf[i][2] = state.b;
  }
}

void effectRainbow(float dtSec) {
  float speedHz = 0.08f + (state.speed / 100.0f) * 1.4f;
  animPhase += dtSec * speedHz * 360.0f;
  if (animPhase >= 360.0f) animPhase -= 360.0f;

  // Intensity controls how many rainbow cycles span the strip (0.4 .. 4.0)
  float cycles = 0.4f + (state.intensity / 100.0f) * 3.6f;
  float n = (float)max((uint16_t)1, state.numLeds);

  for (uint16_t i = 0; i < state.numLeds; i++) {
    float hue = fmodf(animPhase + ((float)i / n) * 360.0f * cycles, 360.0f);
    hsvToRgb(hue, 1.0f, 1.0f, pixelBuf[i][0], pixelBuf[i][1], pixelBuf[i][2]);
  }
}

void effectBreathe(float dtSec) {
  // Organic exponential-sine breathing curve
  float freq = 0.12f + (state.speed / 100.0f) * 1.15f; // cycles/sec
  animPhase += dtSec * freq * TWO_PI;
  if (animPhase >= TWO_PI) animPhase -= TWO_PI;

  float raw = (expf(sinf(animPhase)) - 0.36787944f) / 2.35040238f; // 0..1 smooth
  float depth = 0.25f + (state.intensity / 100.0f) * 0.72f;
  float level = (1.0f - depth) + depth * raw;

  uint8_t rr = clampU8((int)(state.r * level + 0.5f));
  uint8_t gg = clampU8((int)(state.g * level + 0.5f));
  uint8_t bb = clampU8((int)(state.b * level + 0.5f));

  for (uint16_t i = 0; i < state.numLeds; i++) {
    pixelBuf[i][0] = rr;
    pixelBuf[i][1] = gg;
    pixelBuf[i][2] = bb;
  }
}

void effectChase(float dtSec) {
  float pixelsPerSec = 4.0f + (state.speed / 100.0f) * 65.0f;
  animPhase += dtSec * pixelsPerSec;

  // Spacing between pulses: denser with higher intensity
  float spacing = 22.0f - (state.intensity / 100.0f) * 14.0f; // 8..22 LEDs
  if (spacing < 5.0f) spacing = 5.0f;
  float tailLen = spacing * 0.65f;
  animPhase = fmodf(animPhase, spacing);

  for (uint16_t i = 0; i < state.numLeds; i++) {
    float dist = fmodf((float)i - animPhase + spacing * 10.0f, spacing);
    // Reverse distance so bright head leads and smooth tail trails behind
    float back = spacing - dist;
    float lum = 0.04f; // subtle ambient floor
    if (back < 1.2f) {
      lum = 1.0f;
    } else if (back < tailLen) {
      float t = 1.0f - (back - 1.2f) / (tailLen - 1.2f);
      lum = 0.04f + 0.96f * t * t;
    }
    pixelBuf[i][0] = clampU8((int)(state.r * lum + 0.5f));
    pixelBuf[i][1] = clampU8((int)(state.g * lum + 0.5f));
    pixelBuf[i][2] = clampU8((int)(state.b * lum + 0.5f));
  }
}

void effectFire(uint32_t now) {
  static const RgbStop firePalette[] = {
    {  18,   2,   0 }, // warm coal floor
    {  95,   8,   0 }, // deep ember crimson
    { 190,  28,   0 }, // glowing red-orange
    { 248,  92,   2 }, // fiery orange
    { 255, 178,  22 }, // golden flame
    { 255, 244, 185 }  // incandescent core
  };

  uint16_t stepMs = (uint16_t)(52 - (state.speed * 38) / 100); // 14..52 ms
  if (stepMs < 14) stepMs = 14;

  uint16_t n = state.numLeds;
  if (now - lastFireStepMs >= stepMs) {
    lastFireStepMs = now;
    uint8_t cooling = (uint8_t)(8 + ((100 - state.intensity) * 14) / 100);
    uint8_t sparking = (uint8_t)(70 + (state.intensity * 160) / 100);

    // 1. Gentle cooling across the full strip
    for (uint16_t i = 0; i < n; i++) {
      uint8_t cd = random(0, cooling + 1);
      heatBuf[i] = (cd >= heatBuf[i]) ? 0 : (heatBuf[i] - cd);
    }

    // 2. Smooth lateral diffusion with slight upward flame drift
    uint8_t prev = heatBuf[0];
    for (uint16_t i = 1; i + 1 < n; i++) {
      uint8_t cur = heatBuf[i];
      heatBuf[i] = (uint8_t)(((uint16_t)prev * 2 + (uint16_t)cur * 3 + (uint16_t)heatBuf[i + 1]) / 6);
      prev = cur;
    }

    // 3. Ignite vibrant embers along the whole strip (scales cleanly from 1..300 LEDs)
    uint8_t sparkAttempts = max((uint8_t)2, (uint8_t)(n / 18));
    for (uint8_t s = 0; s < sparkAttempts; s++) {
      if (random(255) < sparking) {
        uint16_t y = random(n);
        uint16_t h = (uint16_t)heatBuf[y] + random(110, 210);
        heatBuf[y] = (h > 255) ? 255 : (uint8_t)h;
        if (y + 1 < n) {
          uint16_t h2 = (uint16_t)heatBuf[y + 1] + random(60, 130);
          heatBuf[y + 1] = (h2 > 255) ? 255 : (uint8_t)h2;
        }
      }
    }
  }

  float t = now * 0.001f * (0.8f + state.speed / 60.0f);
  for (uint16_t i = 0; i < n; i++) {
    // Spatial smoothing + gentle billowing hearth glow so flames feel organic & full
    float h = heatBuf[i];
    if (i > 0 && i + 1 < n) {
      h = heatBuf[i - 1] * 0.22f + heatBuf[i] * 0.56f + heatBuf[i + 1] * 0.22f;
    }
    float billow = 0.5f + 0.5f * sinf(i * 0.22f - t * 2.1f + sinf(i * 0.09f + t * 1.3f));
    float emberFloor = (28.0f + state.intensity * 0.45f) * (0.45f + 0.55f * billow);
    float combined = constrain((h * 0.85f + emberFloor) / 255.0f, 0.0f, 1.0f);
    samplePalette(firePalette, 6, combined, pixelBuf[i][0], pixelBuf[i][1], pixelBuf[i][2]);
  }
}

void effectAurora(float dtSec) {
  static const RgbStop auroraPalette[] = {
    {   4,  10,  28 }, // deep arctic night
    {   0, 185, 115 }, // emerald aurora
    {   0, 240, 195 }, // luminous cyan-mint
    {  35,  95, 245 }, // cobalt ribbon
    { 138,  38, 225 }, // violet curtain
    { 225,  45, 165 }  // magenta crown
  };

  float rate = 0.18f + (state.speed / 100.0f) * 1.6f;
  animPhase += dtSec * rate;
  float contrast = 0.55f + (state.intensity / 100.0f) * 0.45f;
  float invN = 1.0f / (float)max((uint16_t)1, state.numLeds);

  for (uint16_t i = 0; i < state.numLeds; i++) {
    float x = (float)i * invN;
    float w1 = sinf(x * 7.5f + animPhase * 0.85f);
    float w2 = sinf(x * 13.0f - animPhase * 1.25f + 1.4f);
    float w3 = sinf(x * 4.2f + animPhase * 0.42f + 2.8f);
    float palettePos = 0.5f + 0.5f * (0.50f * w1 + 0.30f * w2 + 0.20f * w3);

    // Shimmering curtain envelope
    float curtain = 0.5f + 0.5f * sinf(x * 9.5f - animPhase * 0.65f + w3 * 1.6f);
    float lum = (1.0f - contrast * 0.65f) + (contrast * 0.65f) * powf(curtain, 1.4f);

    uint8_t r, g, b;
    samplePalette(auroraPalette, 6, palettePos, r, g, b);
    pixelBuf[i][0] = clampU8((int)(r * lum + 0.5f));
    pixelBuf[i][1] = clampU8((int)(g * lum + 0.5f));
    pixelBuf[i][2] = clampU8((int)(b * lum + 0.5f));
  }
}

void effectSunset(float dtSec) {
  static const RgbStop sunsetPalette[] = {
    {  26,  10,  58 }, // twilight indigo
    { 112,  22,  92 }, // dusk plum
    { 215,  46,  84 }, // rose magenta
    { 255,  88,  34 }, // coral tangerine
    { 255, 148,  20 }, // golden amber
    { 255, 206,  76 }  // sunlit horizon
  };

  float rate = 0.12f + (state.speed / 100.0f) * 1.1f;
  animPhase += dtSec * rate;
  float spread = 0.45f + (state.intensity / 100.0f) * 0.55f;
  float invN = 1.0f / (float)max((uint16_t)1, state.numLeds);

  for (uint16_t i = 0; i < state.numLeds; i++) {
    float x = (float)i * invN;
    // Gentle rolling horizon clouds
    float wave = 0.14f * sinf(x * 6.28318f * 1.5f + animPhase * 0.7f)
               + 0.08f * sinf(x * 6.28318f * 3.0f - animPhase * 0.45f);
    float basePos = 0.5f + (x - 0.5f) * spread + wave;
    float breathe = 0.86f + 0.14f * sinf(animPhase * 0.5f + x * 3.0f);
    basePos = constrain(basePos, 0.0f, 1.0f);

    uint8_t r, g, b;
    samplePalette(sunsetPalette, 6, basePos, r, g, b);
    pixelBuf[i][0] = clampU8((int)(r * breathe + 0.5f));
    pixelBuf[i][1] = clampU8((int)(g * breathe + 0.5f));
    pixelBuf[i][2] = clampU8((int)(b * breathe + 0.5f));
  }
}

void effectOcean(float dtSec) {
  static const RgbStop oceanPalette[] = {
    {   0,  10,  42 }, // abyssal navy
    {   0,  45, 130 }, // deep sapphire
    {   0, 115, 195 }, // azure swell
    {   0, 190, 215 }, // tropical turquoise
    {  70, 235, 225 }, // bioluminescent teal
    { 210, 252, 255 }  // seafoam crest
  };

  float rate = 0.25f + (state.speed / 100.0f) * 2.0f;
  animPhase += dtSec * rate;
  float crestGain = 0.45f + (state.intensity / 100.0f) * 0.55f;
  float invN = 1.0f / (float)max((uint16_t)1, state.numLeds);

  for (uint16_t i = 0; i < state.numLeds; i++) {
    float x = (float)i * invN;
    float s1 = sinf(x * 10.0f - animPhase * 1.0f);
    float s2 = sinf(x * 17.5f + animPhase * 0.75f + 1.1f);
    float s3 = sinf(x * 5.2f  - animPhase * 0.45f + 2.3f);
    float swell = 0.5f + 0.5f * (0.48f * s1 + 0.30f * s2 + 0.22f * s3);

    // Highlight shimmering foam crests at peaks
    float foam = powf(swell, 2.2f) * crestGain;
    float pos = constrain(swell * 0.78f + foam * 0.35f, 0.0f, 1.0f);

    samplePalette(oceanPalette, 6, pos, pixelBuf[i][0], pixelBuf[i][1], pixelBuf[i][2]);
  }
}

void effectComet(float dtSec) {
  uint16_t n = state.numLeds;
  float velocity = 12.0f + (state.speed / 100.0f) * 145.0f; // LEDs/sec
  cometPos += dtSec * velocity * cometDir;

  if (cometPos >= (float)(n - 1)) {
    cometPos = (float)(n - 1);
    cometDir = -1;
  } else if (cometPos <= 0.0f) {
    cometPos = 0.0f;
    cometDir = 1;
  }

  // Smooth exponential trail decay scaled by dt and intensity
  float tailFactor = 0.80f + (state.intensity / 100.0f) * 0.165f; // longer tail with intensity
  float decay = powf(tailFactor, dtSec * 50.0f);

  for (uint16_t i = 0; i < n; i++) {
    pixelBuf[i][0] = (uint8_t)(pixelBuf[i][0] * decay);
    pixelBuf[i][1] = (uint8_t)(pixelBuf[i][1] * decay);
    pixelBuf[i][2] = (uint8_t)(pixelBuf[i][2] * decay);
  }

  // Antialiased glowing comet head (hot white-tinted center blending into chosen color)
  int center = (int)cometPos;
  for (int offset = -2; offset <= 2; offset++) {
    int idx = center + offset;
    if (idx < 0 || idx >= (int)n) continue;
    float dist = fabsf((float)idx - cometPos);
    float weight = max(0.0f, 1.0f - dist / 2.2f);
    weight = weight * weight;

    uint8_t hr = lerpU8(state.r, 255, weight * 0.55f);
    uint8_t hg = lerpU8(state.g, 255, weight * 0.55f);
    uint8_t hb = lerpU8(state.b, 255, weight * 0.55f);

    uint8_t nr = clampU8((int)(hr * weight));
    uint8_t ng = clampU8((int)(hg * weight));
    uint8_t nb = clampU8((int)(hb * weight));

    if (nr > pixelBuf[idx][0]) pixelBuf[idx][0] = nr;
    if (ng > pixelBuf[idx][1]) pixelBuf[idx][1] = ng;
    if (nb > pixelBuf[idx][2]) pixelBuf[idx][2] = nb;
  }
}

void effectSparkle(uint32_t now, float dtSec) {
  uint16_t n = state.numLeds;
  // Softly decay existing stars
  float fadeRate = 0.86f - (state.speed / 100.0f) * 0.14f;
  float decay = powf(fadeRate, dtSec * 50.0f);

  for (uint16_t i = 0; i < n; i++) {
    sparkleBuf[i] = (uint8_t)(sparkleBuf[i] * decay);
  }

  // Spawn new twinkling stars based on speed & intensity
  uint16_t spawnInterval = (uint16_t)(95 - (state.speed * 75) / 100);
  if (now - lastSparkleSpawnMs >= spawnInterval) {
    lastSparkleSpawnMs = now;
    uint8_t stars = 1 + (state.intensity * max((uint16_t)1, (uint16_t)(n / 35))) / 45;
    if (stars > 14) stars = 14;
    for (uint8_t s = 0; s < stars; s++) {
      uint16_t idx = random(n);
      sparkleBuf[idx] = random(180, 256);
      sparkleHue[idx] = random(0, 100); // mix between crisp white and user tint
    }
  }

  // Render subtle ambient base + twinkling stars
  float baseLevel = 0.12f;
  for (uint16_t i = 0; i < n; i++) {
    float sp = sparkleBuf[i] / 255.0f;
    float whiteMix = 0.45f + (sparkleHue[i] / 100.0f) * 0.45f;
    uint8_t sr = lerpU8(state.r, 255, whiteMix);
    uint8_t sg = lerpU8(state.g, 255, whiteMix);
    uint8_t sb = lerpU8(state.b, 255, whiteMix);

    pixelBuf[i][0] = clampU8((int)(state.r * baseLevel + sr * sp));
    pixelBuf[i][1] = clampU8((int)(state.g * baseLevel + sg * sp));
    pixelBuf[i][2] = clampU8((int)(state.b * baseLevel + sb * sp));
  }
}

void effectStrobe(float dtSec) {
  float hz = 1.0f + (state.speed / 100.0f) * 16.0f;
  animPhase += dtSec * hz;
  if (animPhase >= 1.0f) animPhase -= floorf(animPhase);

  float duty = 0.12f + (state.intensity / 100.0f) * 0.38f;
  bool lit = (animPhase < duty);

  for (uint16_t i = 0; i < state.numLeds; i++) {
    pixelBuf[i][0] = lit ? state.r : 0;
    pixelBuf[i][1] = lit ? state.g : 0;
    pixelBuf[i][2] = lit ? state.b : 0;
  }
}

void effectSegments() {
  for (uint16_t i = 0; i < state.numLeds; i++) {
    pixelBuf[i][0] = 0;
    pixelBuf[i][1] = 0;
    pixelBuf[i][2] = 0;
  }
  for (uint8_t s = 0; s < state.segmentCount; s++) {
    const Segment& seg = state.segments[s];
    uint16_t a = min(seg.start, seg.end);
    uint16_t b = max(seg.start, seg.end);
    if (a >= state.numLeds) continue;
    if (b >= state.numLeds) b = state.numLeds - 1;
    for (uint16_t i = a; i <= b; i++) {
      pixelBuf[i][0] = seg.r;
      pixelBuf[i][1] = seg.g;
      pixelBuf[i][2] = seg.b;
    }
  }
}

void renderFrame(uint32_t now, float dtSec) {
  if (state.on) {
    if (state.effect == "solid")         effectSolid();
    else if (state.effect == "rainbow")  effectRainbow(dtSec);
    else if (state.effect == "breathe")  effectBreathe(dtSec);
    else if (state.effect == "chase")    effectChase(dtSec);
    else if (state.effect == "fire")     effectFire(now);
    else if (state.effect == "aurora")   effectAurora(dtSec);
    else if (state.effect == "sunset")   effectSunset(dtSec);
    else if (state.effect == "ocean")    effectOcean(dtSec);
    else if (state.effect == "comet")    effectComet(dtSec);
    else if (state.effect == "sparkle")  effectSparkle(now, dtSec);
    else if (state.effect == "strobe")   effectStrobe(dtSec);
    else if (state.effect == "segments") effectSegments();
    else                                 effectSolid();
  }
  pushBufferWithPowerLimit();
}

// ============================================================================
// Autonomous Script Engine
// ============================================================================
void stopScript(bool persistNvs) {
  if (scriptEngine.active || state.activeScript.length() > 0) {
    scriptEngine.active = false;
    scriptEngine.stepCount = 0;
    scriptEngine.currentStep = 0;
    state.activeScript = "";
    markStateDirty(persistNvs);
  }
}

void applyScriptStep(uint8_t idx) {
  if (idx >= scriptEngine.stepCount) return;
  const ScriptStep& st = scriptEngine.steps[idx];
  if (st.hasOn) state.on = st.on;
  if (st.hasEffect && isValidEffect(st.effect)) state.effect = st.effect;
  if (st.hasColor) {
    state.r = st.r;
    state.g = st.g;
    state.b = st.b;
  }
  if (st.hasBrightness) state.brightness = st.brightness;
  if (st.hasSpeed) state.speed = st.speed;
  if (st.hasIntensity) state.intensity = st.intensity;

  scriptEngine.currentStep = idx;
  scriptEngine.stepStartMs = millis();
  // Notify BLE & MQTT without hammering NVS flash on every step transition
  bleNotifyDirty = true;
  mqttStateDirty = true;
}

void updateScriptEngine(uint32_t now) {
  if (!scriptEngine.active || scriptEngine.stepCount == 0) return;
  const ScriptStep& cur = scriptEngine.steps[scriptEngine.currentStep];
  if (now - scriptEngine.stepStartMs >= cur.durationMs) {
    uint8_t next = scriptEngine.currentStep + 1;
    if (next >= scriptEngine.stepCount) {
      if (scriptEngine.loop) {
        next = 0;
      } else {
        stopScript(false);
        return;
      }
    }
    applyScriptStep(next);
  }
}

// ============================================================================
// JSON Builders & Mutation Handlers
// ============================================================================
String buildInfoJson() {
  JsonDocument doc;
  doc["name"] = DEVICE_NAME;
  doc["device"] = DEVICE_MODEL;
  doc["ip"] = wifiConnected ? WiFi.localIP().toString() : WiFi.softAPIP().toString();
  doc["mdns"] = String(MDNS_HOSTNAME) + ".local";
  doc["ssid"] = wifiConnected ? WiFi.SSID() : wifiSsid;
  doc["rssi"] = wifiConnected ? WiFi.RSSI() : 0;
  doc["mac"] = WiFi.macAddress();
  doc["gpio"] = LED_PIN;
  doc["bleName"] = BLE_DEVICE_NAME;
  doc["bleService"] = BLE_SERVICE_UUID;
  doc["maxLeds"] = MAX_LEDS;
  doc["firmware"] = FIRMWARE_VERSION;
  doc["cloudEnabled"] = cloudEnabled;
  doc["cloudConnected"] = mqttClient.connected();
  doc["cloudBroker"] = cloudBroker;
  doc["cloudPort"] = cloudPort;
  doc["cloudWssUrl"] = cloudWssUrl;
  doc["cloudKey"] = cloudKey;

  String out;
  serializeJson(doc, out);
  return out;
}

String buildRemoteJson() {
  JsonDocument doc;
  doc["enabled"] = cloudEnabled;
  doc["broker"] = cloudBroker;
  doc["port"] = cloudPort;
  doc["wssUrl"] = cloudWssUrl;
  doc["cloudKey"] = cloudKey;
  doc["username"] = cloudUser;
  doc["password"] = cloudPass;
  doc["connected"] = mqttClient.connected();

  String out;
  serializeJson(doc, out);
  return out;
}

String buildStateJson(bool compact) {
  JsonDocument doc;
  doc["on"] = state.on;
  doc["brightness"] = state.brightness;
  doc["r"] = state.r;
  doc["g"] = state.g;
  doc["b"] = state.b;
  doc["effect"] = state.effect;
  doc["speed"] = state.speed;
  doc["intensity"] = state.intensity;
  doc["numLeds"] = state.numLeds;
  doc["rgbOrder"] = state.rgbOrder;
  doc["maxMa"] = state.maxMa;
  doc["activeScript"] = state.activeScript;

  if (!compact || state.segmentCount <= 6) {
    JsonArray segs = doc["segments"].to<JsonArray>();
    for (uint8_t i = 0; i < state.segmentCount; i++) {
      JsonObject o = segs.add<JsonObject>();
      o["start"] = state.segments[i].start;
      o["end"] = state.segments[i].end;
      o["r"] = state.segments[i].r;
      o["g"] = state.segments[i].g;
      o["b"] = state.segments[i].b;
    }
  }

  String out;
  serializeJson(doc, out);
  return out;
}

bool applyStateJson(JsonDocument& doc, bool isBle) {
  (void)isBle;
  uint16_t oldNumLeds = state.numLeds;
  String oldRgbOrder = state.rgbOrder;
  bool keepScript = doc["keepScript"] | false;
  bool touchedManual = false;

  if (!doc["on"].isNull()) {
    state.on = doc["on"].as<bool>();
    touchedManual = true;
  }
  if (!doc["brightness"].isNull()) {
    state.brightness = clampU8(doc["brightness"].as<int>());
    touchedManual = true;
  }
  if (!doc["r"].isNull()) { state.r = clampU8(doc["r"].as<int>()); touchedManual = true; }
  if (!doc["g"].isNull()) { state.g = clampU8(doc["g"].as<int>()); touchedManual = true; }
  if (!doc["b"].isNull()) { state.b = clampU8(doc["b"].as<int>()); touchedManual = true; }

  if (!doc["hex"].isNull()) {
    uint8_t hr, hg, hb;
    if (parseHexColor(doc["hex"].as<String>(), hr, hg, hb)) {
      state.r = hr; state.g = hg; state.b = hb;
      touchedManual = true;
    }
  }

  if (!doc["effect"].isNull()) {
    String eff = doc["effect"].as<String>();
    eff.toLowerCase();
    if (isValidEffect(eff)) {
      state.effect = eff;
      touchedManual = true;
    }
  }
  if (!doc["speed"].isNull()) {
    state.speed = (uint8_t)constrain(doc["speed"].as<int>(), 1, 100);
    touchedManual = true;
  }
  if (!doc["intensity"].isNull()) {
    state.intensity = (uint8_t)constrain(doc["intensity"].as<int>(), 1, 100);
    touchedManual = true;
  }
  if (!doc["numLeds"].isNull()) {
    state.numLeds = (uint16_t)constrain(doc["numLeds"].as<int>(), 1, MAX_LEDS);
  }
  if (!doc["rgbOrder"].isNull()) {
    String ord = doc["rgbOrder"].as<String>();
    ord.toUpperCase();
    if (ord == "GRB" || ord == "RGB") {
      state.rgbOrder = ord;
    }
  }
  if (!doc["maxMa"].isNull()) {
    state.maxMa = (uint16_t)constrain(doc["maxMa"].as<int>(), 500, 10000);
  }
  if (!doc["activeScript"].isNull()) {
    String as = doc["activeScript"].as<String>();
    if (as.length() == 0) {
      stopScript(false);
    } else {
      state.activeScript = as;
    }
  }

  if (touchedManual && !keepScript && scriptEngine.active) {
    stopScript(false);
  }

  applyStripConfig(oldNumLeds, oldRgbOrder);
  markStateDirty(true);
  return true;
}

bool applySegmentsJson(JsonDocument& doc) {
  if (doc["segments"].isNull() || !doc["segments"].is<JsonArray>()) return false;
  JsonArray arr = doc["segments"].as<JsonArray>();
  uint8_t count = 0;
  for (JsonObject obj : arr) {
    if (count >= MAX_SEGMENTS) break;
    int s = constrain(obj["start"] | 0, 0, MAX_LEDS - 1);
    int e = constrain(obj["end"] | (int)(state.numLeds - 1), 0, MAX_LEDS - 1);
    uint8_t r = clampU8(obj["r"] | 0);
    uint8_t g = clampU8(obj["g"] | 0);
    uint8_t b = clampU8(obj["b"] | 0);
    if (!obj["hex"].isNull()) {
      parseHexColor(obj["hex"].as<String>(), r, g, b);
    }
    state.segments[count] = { (uint16_t)s, (uint16_t)e, r, g, b };
    count++;
  }
  if (count == 0) return false;
  state.segmentCount = count;
  state.effect = "segments";
  state.on = true;
  if (scriptEngine.active) stopScript(false);
  markStateDirty(true);
  return true;
}

bool applyScriptJson(JsonDocument& doc) {
  if (doc["stop"] | false) {
    stopScript(true);
    return true;
  }
  if (doc["steps"].isNull() || !doc["steps"].is<JsonArray>()) return false;

  JsonArray arr = doc["steps"].as<JsonArray>();
  uint8_t count = 0;
  for (JsonObject obj : arr) {
    if (count >= MAX_SCRIPT_STEPS) break;
    ScriptStep& st = scriptEngine.steps[count];
    uint32_t dur = obj["durationMs"] | 5000;
    st.durationMs = (dur < 200) ? 200 : dur;

    st.hasOn = !obj["on"].isNull();
    st.on = obj["on"] | true;

    st.hasEffect = !obj["effect"].isNull();
    st.effect = obj["effect"] | "solid";
    st.effect.toLowerCase();

    st.hasColor = (!obj["r"].isNull() || !obj["g"].isNull() || !obj["b"].isNull() || !obj["hex"].isNull());
    st.r = clampU8(obj["r"] | (int)state.r);
    st.g = clampU8(obj["g"] | (int)state.g);
    st.b = clampU8(obj["b"] | (int)state.b);
    if (!obj["hex"].isNull()) {
      parseHexColor(obj["hex"].as<String>(), st.r, st.g, st.b);
    }

    st.hasBrightness = !obj["brightness"].isNull();
    st.brightness = clampU8(obj["brightness"] | (int)state.brightness);

    st.hasSpeed = !obj["speed"].isNull();
    st.speed = (uint8_t)constrain(obj["speed"] | (int)state.speed, 1, 100);

    st.hasIntensity = !obj["intensity"].isNull();
    st.intensity = (uint8_t)constrain(obj["intensity"] | (int)state.intensity, 1, 100);

    count++;
  }
  if (count == 0) return false;

  scriptEngine.name = doc["name"] | "Custom Script";
  scriptEngine.loop = doc["loop"] | true;
  scriptEngine.stepCount = count;
  scriptEngine.active = true;
  state.activeScript = scriptEngine.name;

  applyScriptStep(0);
  return true;
}

bool applyWifiJson(JsonDocument& doc) {
  if (doc["ssid"].isNull()) return false;
  String newSsid = doc["ssid"].as<String>();
  String newPass = doc["password"] | "";
  newSsid.trim();
  if (newSsid.length() == 0 || newSsid.length() > 32) return false;

  wifiSsid = newSsid;
  wifiPass = newPass;
  saveWifiToNvs();

  wifiReconnectPending = true;
  wifiReconnectAtMs = millis() + 450;
  return true;
}

bool applyRemoteJson(JsonDocument& doc) {
  if (!doc["enabled"].isNull()) {
    cloudEnabled = doc["enabled"].as<bool>();
  }
  if (!doc["broker"].isNull()) {
    String b = doc["broker"].as<String>();
    b.trim();
    if (b.length() > 0 && b.length() <= 128) {
      cloudBroker = b;
    }
  }
  if (!doc["port"].isNull()) {
    int p = doc["port"].as<int>();
    if (p >= 1 && p <= 65535) {
      cloudPort = (uint16_t)p;
    }
  }
  if (!doc["wssUrl"].isNull()) {
    String w = doc["wssUrl"].as<String>();
    w.trim();
    if (w.length() > 0 && w.length() <= 160) {
      cloudWssUrl = w;
    }
  }
  if (!doc["cloudKey"].isNull()) {
    String k = doc["cloudKey"].as<String>();
    k.trim();
    if (k.length() >= 4 && k.length() <= 64) {
      cloudKey = k;
    }
  }
  if (doc["regenerateKey"] | false) {
    cloudKey = generateCloudKey();
  }
  if (!doc["username"].isNull()) {
    cloudUser = doc["username"].as<String>();
  }
  if (!doc["password"].isNull()) {
    cloudPass = doc["password"].as<String>();
  }

  saveRemoteToNvs();
  mqttReconfigPending = true;
  mqttReconfigAtMs = millis() + 200;
  return true;
}

// ============================================================================
// HTTP REST Server & Compact Web UI
// ============================================================================
const char INDEX_HTML[] PROGMEM = R"rawliteral(<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lumina ESP32</title>
<style>
  :root{color-scheme:dark;--bg:#0b0f17;--card:#141b29;--fg:#eef2ff;--muted:#94a3b8;--accent:#22c55e}
  *{box-sizing:border-box}
  body{margin:0;padding:20px;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg);display:flex;justify-content:center}
  .wrap{width:100%;max-width:440px;display:flex;flex-direction:column;gap:14px}
  .card{background:var(--card);border:1px solid #243047;border-radius:16px;padding:16px}
  h1{margin:0 0 4px;font-size:1.35rem;display:flex;justify-content:space-between;align-items:center}
  .meta{font-size:.82rem;color:var(--muted)}
  .row{display:flex;gap:10px;align-items:center;margin-top:12px}
  button{background:var(--accent);color:#04120a;border:0;border-radius:10px;padding:10px 16px;font-weight:700;cursor:pointer}
  button.off{background:#334155;color:#e2e8f0}
  input[type=range]{flex:1;accent-color:var(--accent)}
  input[type=color]{width:52px;height:38px;border:0;background:none;cursor:pointer}
  select{flex:1;background:#0f172a;color:var(--fg);border:1px solid #334155;border-radius:10px;padding:9px 10px}
  label{font-size:.85rem;color:var(--muted);min-width:74px}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1><span>Lumina</span><button id="pwr">ON</button></h1>
    <div class="meta" id="info">Connecting...</div>
  </div>
  <div class="card">
    <div class="row"><label>Color</label><input type="color" id="col" value="#00ff00"><span class="meta" id="hex">#00FF00</span></div>
    <div class="row"><label>Brightness</label><input type="range" id="bri" min="0" max="255" value="160"><span class="meta" id="briV">160</span></div>
    <div class="row"><label>Effect</label>
      <select id="eff">
        <option>solid</option><option>rainbow</option><option>breathe</option><option>chase</option>
        <option>fire</option><option>aurora</option><option>sunset</option><option>ocean</option>
        <option>comet</option><option>sparkle</option><option>strobe</option><option>segments</option>
      </select>
    </div>
    <div class="row"><label>Speed</label><input type="range" id="spd" min="1" max="100" value="50"><span class="meta" id="spdV">50</span></div>
    <div class="row"><label>Intensity</label><input type="range" id="int" min="1" max="100" value="60"><span class="meta" id="intV">60</span></div>
  </div>
</div>
<script>
const $=id=>document.getElementById(id);
let st={on:true};
const toHex=(r,g,b)=>'#'+[r,g,b].map(x=>x.toString(16).padStart(2,'0')).join('');
async function post(p){
  const r=await fetch('/api/state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)});
  st=await r.json(); sync();
}
function sync(){
  $('pwr').textContent=st.on?'ON':'OFF';
  $('pwr').className=st.on?'':'off';
  const h=toHex(st.r,st.g,st.b);
  $('col').value=h; $('hex').textContent=h.toUpperCase();
  $('bri').value=st.brightness; $('briV').textContent=st.brightness;
  $('eff').value=st.effect;
  $('spd').value=st.speed; $('spdV').textContent=st.speed;
  $('int').value=st.intensity; $('intV').textContent=st.intensity;
}
async function init(){
  const [i,s]=await Promise.all([fetch('/api/info').then(r=>r.json()),fetch('/api/state').then(r=>r.json())]);
  st=s; sync();
  $('info').textContent=`${i.device} · ${i.ip} · ${i.ssid} (${i.rssi} dBm) · ${s.numLeds} LEDs · Cloud: ${i.cloudConnected?'ON':'OFF'}`;
}
$('pwr').onclick=()=>post({on:!st.on});
$('col').oninput=e=>post({hex:e.target.value});
$('bri').oninput=e=>{$('briV').textContent=e.target.value; post({brightness:+e.target.value});};
$('eff').onchange=e=>post({effect:e.target.value});
$('spd').oninput=e=>{$('spdV').textContent=e.target.value; post({speed:+e.target.value});};
$('int').oninput=e=>{$('intV').textContent=e.target.value; post({intensity:+e.target.value});};
init();
</script>
</body>
</html>)rawliteral";

void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Access-Control-Allow-Private-Network", "true");
  server.sendHeader("Connection", "close");
}

void sendJson(int code, const String& body) {
  sendCorsHeaders();
  server.send(code, "application/json", body);
}

void handleOptions() {
  sendCorsHeaders();
  server.send(204, "text/plain", "");
}

void handleRoot() {
  sendCorsHeaders();
  server.send_P(200, "text/html", INDEX_HTML);
}

void handleGetInfo() {
  sendJson(200, buildInfoJson());
}

void handleGetState() {
  sendJson(200, buildStateJson(false));
}

void handlePostState() {
  if (!server.hasArg("plain")) {
    sendJson(400, "{\"error\":\"Missing JSON body\"}");
    return;
  }
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, server.arg("plain"));
  if (err) {
    sendJson(400, String("{\"error\":\"Invalid JSON: ") + err.c_str() + "\"}");
    return;
  }
  applyStateJson(doc, false);
  sendJson(200, buildStateJson(false));
}

void handlePostSegments() {
  if (!server.hasArg("plain")) {
    sendJson(400, "{\"error\":\"Missing JSON body\"}");
    return;
  }
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, server.arg("plain"));
  if (err) {
    sendJson(400, String("{\"error\":\"Invalid JSON: ") + err.c_str() + "\"}");
    return;
  }
  if (!applySegmentsJson(doc)) {
    sendJson(400, "{\"error\":\"Expected non-empty segments array\"}");
    return;
  }
  sendJson(200, buildStateJson(false));
}

void handlePostScript() {
  if (!server.hasArg("plain")) {
    sendJson(400, "{\"error\":\"Missing JSON body\"}");
    return;
  }
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, server.arg("plain"));
  if (err) {
    sendJson(400, String("{\"error\":\"Invalid JSON: ") + err.c_str() + "\"}");
    return;
  }
  if (!applyScriptJson(doc)) {
    sendJson(400, "{\"error\":\"Expected stop:true or non-empty steps array\"}");
    return;
  }
  sendJson(200, buildStateJson(false));
}

void handlePostWifi() {
  if (!server.hasArg("plain")) {
    sendJson(400, "{\"error\":\"Missing JSON body\"}");
    return;
  }
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, server.arg("plain"));
  if (err) {
    sendJson(400, String("{\"error\":\"Invalid JSON: ") + err.c_str() + "\"}");
    return;
  }
  if (!applyWifiJson(doc)) {
    sendJson(400, "{\"error\":\"Invalid SSID\"}");
    return;
  }
  JsonDocument resp;
  resp["ok"] = true;
  resp["ssid"] = wifiSsid;
  resp["message"] = "Credentials saved; reconnecting";
  String out;
  serializeJson(resp, out);
  sendJson(200, out);
}

static void appendJsonEscaped(String& dst, const char* s) {
  dst += '"';
  while (*s) {
    char c = *s++;
    if (c == '"' || c == '\\') { dst += '\\'; dst += c; }
    else if ((uint8_t)c >= 0x20) { dst += c; }
  }
  dst += '"';
}

void handleGetWifiScan() {
  uint32_t t0 = millis();
  uint32_t heapBefore = ESP.getFreeHeap();

  // Async scan with 100ms/channel dwell so BLE coexistence & WDT never stall
  WiFi.scanDelete();
  int found = WiFi.scanNetworks(true, false, false, 100);
  if (found == WIFI_SCAN_RUNNING) {
    while ((found = WiFi.scanComplete()) == WIFI_SCAN_RUNNING) {
      if (millis() - t0 > 7000) {
        break;
      }
      delay(25);
    }
  }

  ScannedNetwork nets[MAX_WIFI_SCAN_NETS];
  int uniqueCount = 0;

  if (found > 0) {
    for (int i = 0; i < found; i++) {
      String ssid = WiFi.SSID(i);
      if (ssid.length() == 0) continue; // skip hidden empty SSIDs
      int32_t rssi = WiFi.RSSI(i);
      bool secure = (WiFi.encryptionType(i) != WIFI_AUTH_OPEN);
      int32_t ch = WiFi.channel(i);

      // Deduplicate keeping strongest RSSI
      int existingIdx = -1;
      for (int j = 0; j < uniqueCount; j++) {
        if (ssid.equals(nets[j].ssid)) {
          existingIdx = j;
          break;
        }
      }

      if (existingIdx >= 0) {
        if (rssi > nets[existingIdx].rssi) {
          nets[existingIdx].rssi = rssi;
          nets[existingIdx].secure = secure;
          nets[existingIdx].channel = ch;
        }
      } else if (uniqueCount < MAX_WIFI_SCAN_NETS) {
        strncpy(nets[uniqueCount].ssid, ssid.c_str(), 32);
        nets[uniqueCount].ssid[32] = '\0';
        nets[uniqueCount].rssi = rssi;
        nets[uniqueCount].secure = secure;
        nets[uniqueCount].channel = ch;
        uniqueCount++;
      } else {
        // Replace weakest entry if this AP is stronger
        int weakest = 0;
        for (int j = 1; j < uniqueCount; j++) {
          if (nets[j].rssi < nets[weakest].rssi) weakest = j;
        }
        if (rssi > nets[weakest].rssi) {
          strncpy(nets[weakest].ssid, ssid.c_str(), 32);
          nets[weakest].ssid[32] = '\0';
          nets[weakest].rssi = rssi;
          nets[weakest].secure = secure;
          nets[weakest].channel = ch;
        }
      }
    }
  }
  WiFi.scanDelete();

  // Sort strongest-first (descending RSSI)
  for (int i = 0; i < uniqueCount - 1; i++) {
    for (int j = i + 1; j < uniqueCount; j++) {
      if (nets[j].rssi > nets[i].rssi) {
        ScannedNetwork tmp = nets[i];
        nets[i] = nets[j];
        nets[j] = tmp;
      }
    }
  }

  // Build JSON directly without extra JsonDocument heap pressure
  String out;
  out.reserve(64 + uniqueCount * 68);
  out += "{\"networks\":[";
  for (int i = 0; i < uniqueCount; i++) {
    if (i > 0) out += ',';
    out += "{\"ssid\":";
    appendJsonEscaped(out, nets[i].ssid);
    out += ",\"rssi\":";
    out += String(nets[i].rssi);
    out += ",\"secure\":";
    out += nets[i].secure ? "true" : "false";
    out += ",\"channel\":";
    out += String(nets[i].channel);
    out += '}';
  }
  out += "]}";

  // Allow STA radio to settle back on home channel before transmitting response
  delay(80);
  Serial.printf("[WiFiScan] raw=%d unique=%d ms=%lu heap=%u->%u\n",
                found, uniqueCount, (unsigned long)(millis() - t0),
                heapBefore, ESP.getFreeHeap());
  sendJson(200, out);
}

void handleGetRemote() {
  sendJson(200, buildRemoteJson());
}

void handlePostRemote() {
  if (!server.hasArg("plain")) {
    sendJson(400, "{\"error\":\"Missing JSON body\"}");
    return;
  }
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, server.arg("plain"));
  if (err) {
    sendJson(400, String("{\"error\":\"Invalid JSON: ") + err.c_str() + "\"}");
    return;
  }
  applyRemoteJson(doc);
  sendJson(200, buildRemoteJson());
}

void initHttpServer() {
  server.on("/", HTTP_GET, handleRoot);
  server.on("/api/info", HTTP_GET, handleGetInfo);
  server.on("/api/info", HTTP_OPTIONS, handleOptions);
  server.on("/api/state", HTTP_GET, handleGetState);
  server.on("/api/state", HTTP_POST, handlePostState);
  server.on("/api/state", HTTP_OPTIONS, handleOptions);
  server.on("/api/segments", HTTP_POST, handlePostSegments);
  server.on("/api/segments", HTTP_OPTIONS, handleOptions);
  server.on("/api/script", HTTP_POST, handlePostScript);
  server.on("/api/script", HTTP_OPTIONS, handleOptions);
  server.on("/api/wifi", HTTP_POST, handlePostWifi);
  server.on("/api/wifi", HTTP_OPTIONS, handleOptions);
  server.on("/api/wifi/scan", HTTP_GET, handleGetWifiScan);
  server.on("/api/wifi/scan", HTTP_OPTIONS, handleOptions);
  server.on("/api/remote", HTTP_GET, handleGetRemote);
  server.on("/api/remote", HTTP_POST, handlePostRemote);
  server.on("/api/remote", HTTP_OPTIONS, handleOptions);
  server.onNotFound([]() {
    if (server.method() == HTTP_OPTIONS) {
      handleOptions();
    } else {
      sendJson(404, "{\"error\":\"Not found\"}");
    }
  });
  server.begin();
  Serial.println("[HTTP] REST server listening on port 80");
}

// ============================================================================
// Non-Blocking Wi-Fi Manager & mDNS
// ============================================================================
void startWifiSta() {
  WiFi.setHostname(MDNS_HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
  lastWifiRetryMs = millis();
  Serial.printf("[WiFi] Connecting to '%s'...\n", wifiSsid.c_str());
}

void startMdnsIfNeeded() {
  if (!mdnsStarted) {
    if (MDNS.begin(MDNS_HOSTNAME)) {
      MDNS.addService("http", "tcp", 80);
      mdnsStarted = true;
      Serial.println("[mDNS] Started: http://" MDNS_HOSTNAME ".local");
    } else {
      Serial.println("[mDNS] Failed to start");
    }
  }
}

void startUdpDiscoveryIfNeeded() {
  if (!udpDiscoveryStarted) {
    if (discoveryUdp.begin(UDP_DISCOVERY_PORT)) {
      udpDiscoveryStarted = true;
      Serial.printf("[UDP] Discovery listening on port %u\n", UDP_DISCOVERY_PORT);
    }
  }
}

void stopUdpDiscovery() {
  if (udpDiscoveryStarted) {
    discoveryUdp.stop();
    udpDiscoveryStarted = false;
  }
}

void handleUdpDiscovery() {
  if (!udpDiscoveryStarted) return;
  int packetSize = discoveryUdp.parsePacket();
  if (packetSize <= 0) return;

  char buf[64];
  int len = discoveryUdp.read(buf, sizeof(buf) - 1);
  if (len <= 0) return;
  buf[len] = '\0';

  if (strncmp(buf, "LUMINA_DISCOVER", 15) == 0) {
    String info = buildInfoJson();
    discoveryUdp.beginPacket(discoveryUdp.remoteIP(), discoveryUdp.remotePort());
    discoveryUdp.write((const uint8_t*)info.c_str(), info.length());
    discoveryUdp.endPacket();
    Serial.printf("[UDP] Discovery reply -> %s:%u\n",
                  discoveryUdp.remoteIP().toString().c_str(),
                  discoveryUdp.remotePort());
  }
}

void manageWifi(uint32_t now) {
  if (wifiReconnectPending && now >= wifiReconnectAtMs) {
    wifiReconnectPending = false;
    disconnectMqttGracefully();
    stopUdpDiscovery();
    wifiConnected = false;
    mdnsStarted = false;
    MDNS.end();
    WiFi.disconnect(false);
    WiFi.mode(fallbackApActive ? WIFI_AP_STA : WIFI_STA);
    startWifiSta();
    wifiBootMs = now;
    return;
  }

  wl_status_t st = WiFi.status();
  if (st == WL_CONNECTED) {
    if (!wifiConnected) {
      wifiConnected = true;
      Serial.printf("[WiFi] Connected! IP: %s  RSSI: %d dBm  MAC: %s\n",
                    WiFi.localIP().toString().c_str(),
                    WiFi.RSSI(),
                    WiFi.macAddress().c_str());
      if (fallbackApActive) {
        WiFi.softAPdisconnect(true);
        WiFi.mode(WIFI_STA);
        fallbackApActive = false;
        Serial.println("[WiFi] Fallback AP disabled (STA connected)");
      }
      startMdnsIfNeeded();
      startUdpDiscoveryIfNeeded();
      mqttReconnectNow = cloudEnabled;
      mqttInfoDirty = true;
    }
  } else {
    if (wifiConnected) {
      wifiConnected = false;
      mqttWasConnected = false;
      stopUdpDiscovery();
      Serial.println("[WiFi] Disconnected; watchdog will retry");
      lastWifiRetryMs = now;
    }

    // Enable fallback SoftAP if STA hasn't connected within 25 seconds
    if (!fallbackApActive && (now - wifiBootMs >= WIFI_AP_FALLBACK_MS)) {
      WiFi.mode(WIFI_AP_STA);
      WiFi.softAP(FALLBACK_AP_SSID, FALLBACK_AP_PASS);
      fallbackApActive = true;
      startUdpDiscoveryIfNeeded();
      Serial.printf("[WiFi] Fallback AP active: '%s' IP: %s\n",
                    FALLBACK_AP_SSID,
                    WiFi.softAPIP().toString().c_str());
    }

    // Periodically retry STA every 30s without blocking animations
    if (now - lastWifiRetryMs >= WIFI_RETRY_MS) {
      lastWifiRetryMs = now;
      Serial.printf("[WiFi] Retrying STA '%s'...\n", wifiSsid.c_str());
      WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
    }
  }
}

// ============================================================================
// Setup & Loop
// ============================================================================
void setup() {
  Serial.begin(115200);
  delay(150);
  Serial.println();
  Serial.println("============================================");
  Serial.println("  Lumina Smart Lighting Firmware v" FIRMWARE_VERSION);
  Serial.println("============================================");

  loadFromNvs();
  randomSeed(esp_random());

  // Initialize zero-copy hardware RMT WS2812B driver immediately on boot
  initLedDriver();
  memset(txBuf, 0, sizeof(txBuf));
  showLedStrip(MAX_LEDS); // Clear all 400 possible pixels once at startup

  memset(pixelBuf, 0, sizeof(pixelBuf));
  memset(heatBuf, 0, sizeof(heatBuf));
  memset(sparkleBuf, 0, sizeof(sparkleBuf));
  renderFrame(millis(), 0.02f);

  Serial.printf("[LED] GPIO %d | %u LEDs | %s | Max %u mA | Effect: %s\n",
                LED_PIN, state.numLeds, state.rgbOrder.c_str(), state.maxMa, state.effect.c_str());

  // Start Wi-Fi STA (non-blocking)
  WiFi.mode(WIFI_STA);
  wifiBootMs = millis();
  startWifiSta();

  // Start HTTP REST API server
  initHttpServer();

  // Initialize MQTT Cloud Relay client
  initMqtt();

  // Start BLE GATT server
  initBle();

  Serial.printf("[SYS] Free heap: %u bytes (max alloc: %u)\n", ESP.getFreeHeap(), ESP.getMaxAllocHeap());
  lastFrameMs = millis();
}

void loop() {
  uint32_t now = millis();

  // 1. Handle HTTP requests & UDP LAN discovery
  server.handleClient();
  handleUdpDiscovery();

  // 2. Process queued BLE & MQTT commands safely on main loop
  processBleQueue();
  processMqttQueue();

  // 3. Restart BLE advertising after disconnect (with short non-blocking settle)
  if (bleNeedsRestartAdv && (now - bleDisconnectMs >= 250)) {
    bleNeedsRestartAdv = false;
    BLEDevice::startAdvertising();
    Serial.println("[BLE] Re-advertising after disconnect");
  }

  // 4. Push debounced BLE state notifications
  if (bleNotifyDirty) {
    notifyBleState(false);
  }

  // 5. Autonomous lighting script step progression
  updateScriptEngine(now);

  // 6. Render smooth LED effects at ~50 FPS
  if (now - lastFrameMs >= FRAME_INTERVAL_MS) {
    float dtSec = (now - lastFrameMs) / 1000.0f;
    if (dtSec > 0.1f) dtSec = 0.1f;
    lastFrameMs = now;
    renderFrame(now, dtSec);
  }

  // 7. Non-blocking Wi-Fi & mDNS watchdog
  manageWifi(now);

  // 8. Non-blocking MQTT Cloud Relay loop & reconnect
  manageMqtt(now);

  // 9. Debounced NVS persistence (2s after last change)
  if (nvsDirty && (now - nvsDirtySinceMs >= NVS_DEBOUNCE_MS)) {
    saveStateToNvs();
  }
}
