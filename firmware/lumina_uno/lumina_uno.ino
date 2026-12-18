/*
 * Lumina Smart Lighting — Arduino Uno + HC-05 (CSR BC417) Firmware (v1.0.0)
 *
 * Wiring:
 *   WS2812B DIN (Green) -> Arduino D6 (330-470 ohm series resistor recommended)
 *   WS2812B GND (White) -> LM25 OUT- (GND) AND Arduino GND (common ground!)
 *   WS2812B +5V (Red)   -> LM25 OUT+ (5.0V)
 *
 *   HC-05 VCC           -> Arduino 5V
 *   HC-05 GND           -> Arduino GND
 *   HC-05 TXD           -> Arduino D10 (SoftwareSerial RX)
 *   HC-05 RXD           -> Arduino D11 (SoftwareSerial TX, via 1k/2k divider)
 *   HC-05 EN / STATE    -> Leave unconnected
 *
 * Default on boot: All 350 LEDs SOLID WHITE (255, 255, 255) with smart 4000 mA
 * power limiting so all 350 bulbs stay steady on a 5V 5A LM25 supply.
 *
 * Control Protocol (newline-terminated, works on USB 115200 & HC-05 9600):
 *   ON / OFF / P,1 / P,0          Power on/off
 *   C,r,g,b                       Solid color (0..255 each)
 *   W                             Solid white (255,255,255)
 *   B,val                         Brightness (0..255)
 *   E,name                        Effect: solid, rainbow, breathe, chase, fire,
 *                                         aurora, sunset, ocean, comet, sparkle,
 *                                         strobe, segments
 *   S,val                         Speed (1..100)
 *   I,val                         Intensity (1..100)
 *   N,count                       Active LED count (1..350)
 *   O,GRB / O,RGB                 Strip color order
 *   M,mA                          Max power limit in mA (500..10000)
 *   Z,idx,start,end,r,g,b         Define zone segment (idx 0..5)
 *   ZCLR                          Reset zones
 *   ZA                            Activate segments effect
 *   STATUS / ?                    Return compact JSON state
 *   PING                          Return PONG,Lumina-Uno,350
 */

#include <Adafruit_NeoPixel.h>
#include <SoftwareSerial.h>
#include <avr/pgmspace.h>

// ---------------- Pin & Hardware Configuration ----------------
#define LED_PIN        6
#define BT_RX_PIN      10   // Connect to HC-05 TXD
#define BT_TX_PIN      11   // Connect to HC-05 RXD (through 1k/2k divider)

#define MAX_LEDS       350
#define MAX_SEGMENTS   6
#define CMD_BUF_SIZE   84

// ---------------- Effects Enum ----------------
enum EffectId : uint8_t {
  FX_SOLID = 0,
  FX_RAINBOW,
  FX_BREATHE,
  FX_CHASE,
  FX_FIRE,
  FX_AURORA,
  FX_SUNSET,
  FX_OCEAN,
  FX_COMET,
  FX_SPARKLE,
  FX_STROBE,
  FX_SEGMENTS
};

struct Segment {
  uint16_t start;
  uint16_t end;
  uint8_t r;
  uint8_t g;
  uint8_t b;
};

// ---------------- Global Objects & State ----------------
Adafruit_NeoPixel strip(MAX_LEDS, LED_PIN, NEO_GRB + NEO_KHZ800);
SoftwareSerial btSerial(BT_RX_PIN, BT_TX_PIN);

// Default boot state: ALL 350 LEDs SOLID WHITE
bool     powerOn    = true;
uint8_t  brightness = 180;
uint8_t  curR       = 255;
uint8_t  curG       = 255;
uint8_t  curB       = 255;
EffectId curEffect  = FX_SOLID;
uint8_t  fxSpeed    = 50;
uint8_t  fxIntens   = 60;
uint16_t numLeds    = 350;
bool     orderRgb   = false; // false = GRB (standard WS2812B), true = RGB
uint16_t maxMa      = 4000;  // Safe ceiling for 5V 5A LM25 supply

Segment  segments[MAX_SEGMENTS];
uint8_t  segmentCount = 1;

bool     needsRender  = true;
uint32_t lastFrameMs  = 0;
uint32_t lastStaticMs = 0;
uint32_t lastRxMs     = 0;
uint16_t animPhase    = 0;

// Separate tiny RX buffers for USB Serial and HC-05 Bluetooth
char     usbBuf[CMD_BUF_SIZE];
uint8_t  usbLen = 0;
char     btBuf[CMD_BUF_SIZE];
uint8_t  btLen  = 0;

// Fast 64-entry quarter-wave? Full 64-entry sine LUT (0..255) in Flash (PROGMEM)
const uint8_t SIN64[64] PROGMEM = {
  128,140,152,165,176,188,198,208,218,226,234,240,245,249,252,254,
  255,254,252,249,245,240,234,226,218,208,198,188,176,165,152,140,
  128,115,103, 90, 79, 67, 57, 47, 37, 29, 21, 15, 10,  6,  3,  1,
    0,  1,  3,  6, 10, 15, 21, 29, 37, 47, 57, 67, 79, 90,103,115
};

static inline uint8_t sin8(uint8_t x) {
  return pgm_read_byte(&SIN64[(x >> 2) & 63]);
}

static inline uint8_t scale8(uint8_t v, uint8_t s) {
  return (uint8_t)(((uint16_t)v * (uint16_t)s) >> 8);
}

static void hsvToRgb(uint8_t h, uint8_t s, uint8_t v, uint8_t &r, uint8_t &g, uint8_t &b) {
  if (s == 0) { r = g = b = v; return; }
  uint8_t region = h / 43;
  uint8_t rem = (h - (region * 43)) * 6;
  uint8_t p = scale8(v, 255 - s);
  uint8_t q = scale8(v, 255 - scale8(s, rem));
  uint8_t t = scale8(v, 255 - scale8(s, 255 - rem));
  switch (region) {
    case 0:  r = v; g = t; b = p; break;
    case 1:  r = q; g = v; b = p; break;
    case 2:  r = p; g = v; b = t; break;
    case 3:  r = p; g = q; b = v; break;
    case 4:  r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
}

static void lerpRgb(uint8_t r1, uint8_t g1, uint8_t b1,
                    uint8_t r2, uint8_t g2, uint8_t b2,
                    uint8_t mix, uint8_t &ro, uint8_t &go, uint8_t &bo) {
  uint16_t inv = 255 - mix;
  ro = (uint8_t)(((uint16_t)r1 * inv + (uint16_t)r2 * mix) >> 8);
  go = (uint8_t)(((uint16_t)g1 * inv + (uint16_t)g2 * mix) >> 8);
  bo = (uint8_t)(((uint16_t)b1 * inv + (uint16_t)b2 * mix) >> 8);
}

static const __FlashStringHelper* effectName(EffectId fx) {
  switch (fx) {
    case FX_SOLID:    return F("solid");
    case FX_RAINBOW:  return F("rainbow");
    case FX_BREATHE:  return F("breathe");
    case FX_CHASE:    return F("chase");
    case FX_FIRE:     return F("fire");
    case FX_AURORA:   return F("aurora");
    case FX_SUNSET:   return F("sunset");
    case FX_OCEAN:    return F("ocean");
    case FX_COMET:    return F("comet");
    case FX_SPARKLE:  return F("sparkle");
    case FX_STROBE:   return F("strobe");
    case FX_SEGMENTS: return F("segments");
    default:          return F("solid");
  }
}

static EffectId parseEffect(const char* name) {
  if (strcasecmp_P(name, PSTR("solid")) == 0)    return FX_SOLID;
  if (strcasecmp_P(name, PSTR("rainbow")) == 0)  return FX_RAINBOW;
  if (strcasecmp_P(name, PSTR("breathe")) == 0)  return FX_BREATHE;
  if (strcasecmp_P(name, PSTR("chase")) == 0)    return FX_CHASE;
  if (strcasecmp_P(name, PSTR("fire")) == 0)     return FX_FIRE;
  if (strcasecmp_P(name, PSTR("aurora")) == 0)   return FX_AURORA;
  if (strcasecmp_P(name, PSTR("sunset")) == 0)   return FX_SUNSET;
  if (strcasecmp_P(name, PSTR("ocean")) == 0)    return FX_OCEAN;
  if (strcasecmp_P(name, PSTR("comet")) == 0)    return FX_COMET;
  if (strcasecmp_P(name, PSTR("sparkle")) == 0)  return FX_SPARKLE;
  if (strcasecmp_P(name, PSTR("strobe")) == 0)   return FX_STROBE;
  if (strcasecmp_P(name, PSTR("segments")) == 0) return FX_SEGMENTS;
  return curEffect;
}

// Compute safe brightness scale (0..255) honoring maxMa across active LEDs
static uint8_t computeSafeScale(uint32_t rawChannelSum) {
  if (!powerOn || brightness == 0 || rawChannelSum == 0) return 0;
  // Each channel at 255 draws ~20 mA => rawMa = rawChannelSum * 20 / 255
  // With user brightness: estMa = rawChannelSum * brightness * 20 / 65025
  uint32_t estMa = (rawChannelSum * (uint32_t)brightness) / 3251UL;
  if (estMa <= (uint32_t)maxMa) {
    return brightness;
  }
  uint32_t scaled = ((uint32_t)brightness * (uint32_t)maxMa) / estMa;
  if (scaled < 8) scaled = 8; // keep dimly visible
  if (scaled > 255) scaled = 255;
  return (uint8_t)scaled;
}

static inline void setPixelScaled(uint16_t i, uint8_t r, uint8_t g, uint8_t b, uint8_t scale) {
  strip.setPixelColor(i, scale8(r, scale), scale8(g, scale), scale8(b, scale));
}

// ---------------- Render Engine (Zero-Heap, 5V Power-Protected) ----------------
static void renderStrip() {
  // Clear unused tail beyond numLeds
  for (uint16_t i = numLeds; i < MAX_LEDS; i++) {
    strip.setPixelColor(i, 0);
  }

  if (!powerOn || brightness == 0) {
    strip.clear();
    strip.show();
    return;
  }

  // Fast-path for Solid (also default 350 white on boot!)
  if (curEffect == FX_SOLID) {
    uint32_t sum = (uint32_t)numLeds * ((uint32_t)curR + curG + curB);
    uint8_t sc = computeSafeScale(sum);
    uint32_t c = strip.Color(scale8(curR, sc), scale8(curG, sc), scale8(curB, sc));
    for (uint16_t i = 0; i < numLeds; i++) {
      strip.setPixelColor(i, c);
    }
    strip.show();
    return;
  }

  if (curEffect == FX_SEGMENTS) {
    // Estimate power sum from segments
    uint32_t sum = 0;
    for (uint8_t s = 0; s < segmentCount; s++) {
      uint16_t st = segments[s].start;
      uint16_t en = segments[s].end < numLeds ? segments[s].end : (numLeds - 1);
      if (st <= en) {
        sum += (uint32_t)(en - st + 1) * ((uint32_t)segments[s].r + segments[s].g + segments[s].b);
      }
    }
    uint8_t sc = computeSafeScale(sum);
    strip.clear();
    for (uint8_t s = 0; s < segmentCount; s++) {
      uint16_t st = segments[s].start;
      uint16_t en = segments[s].end < numLeds ? segments[s].end : (numLeds - 1);
      uint32_t c = strip.Color(
        scale8(segments[s].r, sc),
        scale8(segments[s].g, sc),
        scale8(segments[s].b, sc)
      );
      for (uint16_t i = st; i <= en && i < numLeds; i++) {
        strip.setPixelColor(i, c);
      }
    }
    strip.show();
    return;
  }

  // Dynamic effects: compute conservative power scale assuming ~55% average channel load
  uint32_t estRaw = (uint32_t)numLeds * 420UL;
  if (curEffect == FX_BREATHE || curEffect == FX_STROBE) {
    estRaw = (uint32_t)numLeds * ((uint32_t)curR + curG + curB);
  }
  uint8_t sc = computeSafeScale(estRaw);
  uint8_t phase8 = (uint8_t)(animPhase & 0xFF);

  switch (curEffect) {
    case FX_RAINBOW: {
      uint8_t spread = (uint8_t)(1 + (fxIntens / 25));
      for (uint16_t i = 0; i < numLeds; i++) {
        uint8_t r, g, b;
        hsvToRgb((uint8_t)((i * spread) + phase8), 255, 255, r, g, b);
        setPixelScaled(i, r, g, b, sc);
      }
      break;
    }
    case FX_BREATHE: {
      uint8_t w = sin8(phase8);
      uint8_t lvl = 16 + scale8(w, 239);
      uint8_t eff = scale8(lvl, sc);
      uint32_t c = strip.Color(scale8(curR, eff), scale8(curG, eff), scale8(curB, eff));
      for (uint16_t i = 0; i < numLeds; i++) strip.setPixelColor(i, c);
      break;
    }
    case FX_CHASE: {
      uint8_t step = (animPhase >> 2) % 6;
      uint32_t onC = strip.Color(scale8(curR, sc), scale8(curG, sc), scale8(curB, sc));
      uint32_t dimC = strip.Color(scale8(curR, sc >> 4), scale8(curG, sc >> 4), scale8(curB, sc >> 4));
      for (uint16_t i = 0; i < numLeds; i++) {
        uint8_t m = (i + step) % 6;
        strip.setPixelColor(i, (m < 2) ? onC : dimC);
      }
      break;
    }
    case FX_FIRE: {
      // Zero-RAM procedural hearth flicker
      for (uint16_t i = 0; i < numLeds; i++) {
        uint8_t n1 = sin8((uint8_t)(i * 19 + animPhase * 3));
        uint8_t n2 = sin8((uint8_t)(i * 37 - animPhase * 5));
        uint8_t heat = (uint8_t)(((uint16_t)n1 + n2) >> 1);
        heat = 80 + scale8(heat, 175);
        uint8_t r = heat;
        uint8_t g = (heat > 110) ? scale8((uint8_t)(heat - 110) * 2, 170) : 0;
        uint8_t b = (heat > 220) ? (uint8_t)((heat - 220) * 2) : 0;
        setPixelScaled(i, r, g, b, sc);
      }
      break;
    }
    case FX_AURORA: {
      for (uint16_t i = 0; i < numLeds; i++) {
        uint8_t w1 = sin8((uint8_t)(i * 4 + phase8));
        uint8_t w2 = sin8((uint8_t)(i * 7 - (phase8 >> 1)));
        uint8_t r, g, b;
        if (w1 < 128) {
          lerpRgb(0, 230, 130, 0, 150, 220, w1 << 1, r, g, b);
        } else {
          lerpRgb(0, 150, 220, 110, 40, 230, (w1 - 128) << 1, r, g, b);
        }
        uint8_t env = 90 + scale8(w2, 165);
        setPixelScaled(i, scale8(r, env), scale8(g, env), scale8(b, env), sc);
      }
      break;
    }
    case FX_SUNSET: {
      for (uint16_t i = 0; i < numLeds; i++) {
        uint8_t w = sin8((uint8_t)(i * 3 + phase8));
        uint8_t r, g, b;
        if (w < 128) {
          lerpRgb(255, 65, 10, 255, 145, 30, w << 1, r, g, b);
        } else {
          lerpRgb(255, 145, 30, 165, 30, 95, (w - 128) << 1, r, g, b);
        }
        setPixelScaled(i, r, g, b, sc);
      }
      break;
    }
    case FX_OCEAN: {
      for (uint16_t i = 0; i < numLeds; i++) {
        uint8_t w = sin8((uint8_t)(i * 5 + phase8));
        uint8_t r, g, b;
        lerpRgb(0, 25, 130, 0, 215, 225, w, r, g, b);
        setPixelScaled(i, r, g, b, sc);
      }
      break;
    }
    case FX_COMET: {
      uint16_t head = (animPhase) % numLeds;
      uint8_t tailLen = 14 + (fxIntens / 4);
      for (uint16_t i = 0; i < numLeds; i++) {
        uint16_t dist = (head >= i) ? (head - i) : (head + numLeds - i);
        if (dist < tailLen) {
          uint8_t fade = 255 - (uint8_t)((dist * 255UL) / tailLen);
          fade = scale8(fade, fade);
          setPixelScaled(i, scale8(curR, fade), scale8(curG, fade), scale8(curB, fade), sc);
        } else {
          strip.setPixelColor(i, 0);
        }
      }
      break;
    }
    case FX_SPARKLE: {
      uint32_t baseC = strip.Color(scale8(curR, sc >> 3), scale8(curG, sc >> 3), scale8(curB, sc >> 3));
      for (uint16_t i = 0; i < numLeds; i++) strip.setPixelColor(i, baseC);
      uint8_t sparks = 4 + (fxIntens / 10);
      for (uint8_t k = 0; k < sparks; k++) {
        uint16_t idx = (uint16_t)((animPhase * 37U + k * 73U + (uint16_t)micros()) % numLeds);
        setPixelScaled(idx, 255, 255, 255, sc);
      }
      break;
    }
    case FX_STROBE: {
      bool flash = ((animPhase >> 1) & 1) == 0;
      uint32_t c = flash ? strip.Color(scale8(curR, sc), scale8(curG, sc), scale8(curB, sc)) : 0;
      for (uint16_t i = 0; i < numLeds; i++) strip.setPixelColor(i, c);
      break;
    }
    default:
      break;
  }

  strip.show();
}

// ---------------- Status Output (Compact JSON) ----------------
static void printStatus(Stream &out) {
  out.print(F("{\"on\":"));
  out.print(powerOn ? F("true") : F("false"));
  out.print(F(",\"brightness\":"));
  out.print(brightness);
  out.print(F(",\"r\":"));
  out.print(curR);
  out.print(F(",\"g\":"));
  out.print(curG);
  out.print(F(",\"b\":"));
  out.print(curB);
  out.print(F(",\"effect\":\""));
  out.print(effectName(curEffect));
  out.print(F("\",\"speed\":"));
  out.print(fxSpeed);
  out.print(F(",\"intensity\":"));
  out.print(fxIntens);
  out.print(F(",\"numLeds\":"));
  out.print(numLeds);
  out.print(F(",\"maxLeds\":"));
  out.print(MAX_LEDS);
  out.print(F(",\"rgbOrder\":\""));
  out.print(orderRgb ? F("RGB") : F("GRB"));
  out.print(F("\",\"maxMa\":"));
  out.print(maxMa);
  out.println(F(",\"device\":\"Arduino-Uno-HC05\",\"firmware\":\"1.0.0\"}"));
}

// ---------------- Command Parser (Zero-Heap) ----------------
static void handleCommand(char* line, Stream &reply) {
  // Trim leading/trailing whitespace
  while (*line == ' ' || *line == '\t') line++;
  int len = strlen(line);
  while (len > 0 && (line[len - 1] == ' ' || line[len - 1] == '\t' || line[len - 1] == '\r' || line[len - 1] == '\n')) {
    line[--len] = '\0';
  }
  if (len == 0) return;

  if (strcasecmp_P(line, PSTR("PING")) == 0) {
    reply.println(F("PONG,Lumina-Uno,350"));
    return;
  }
  if (strcasecmp_P(line, PSTR("STATUS")) == 0 || strcmp(line, "?") == 0) {
    printStatus(reply);
    return;
  }
  if (strcasecmp_P(line, PSTR("ON")) == 0) {
    powerOn = true;
    needsRender = true;
    printStatus(reply);
    return;
  }
  if (strcasecmp_P(line, PSTR("OFF")) == 0) {
    powerOn = false;
    needsRender = true;
    printStatus(reply);
    return;
  }
  if (strcasecmp_P(line, PSTR("W")) == 0 || strcasecmp_P(line, PSTR("WHITE")) == 0) {
    powerOn = true;
    curR = 255; curG = 255; curB = 255;
    curEffect = FX_SOLID;
    needsRender = true;
    printStatus(reply);
    return;
  }
  if (strcasecmp_P(line, PSTR("ZCLR")) == 0) {
    segmentCount = 1;
    segments[0] = { 0, (uint16_t)(numLeds - 1), curR, curG, curB };
    needsRender = true;
    printStatus(reply);
    return;
  }
  if (strcasecmp_P(line, PSTR("ZA")) == 0) {
    powerOn = true;
    curEffect = FX_SEGMENTS;
    needsRender = true;
    printStatus(reply);
    return;
  }

  // Comma-separated commands: P,1 | C,r,g,b | B,v | E,name | S,v | I,v | N,v | O,GRB | M,v | Z,i,s,e,r,g,b
  char cmd = line[0];
  if (cmd >= 'a' && cmd <= 'z') cmd -= 32;
  if (line[1] != ',') {
    reply.println(F("ERR,UNKNOWN_CMD"));
    return;
  }
  char* arg = line + 2;

  switch (cmd) {
    case 'P': {
      powerOn = (atoi(arg) != 0);
      needsRender = true;
      break;
    }
    case 'C': {
      int r = atoi(arg);
      char* p1 = strchr(arg, ',');
      if (!p1) break;
      int g = atoi(p1 + 1);
      char* p2 = strchr(p1 + 1, ',');
      if (!p2) break;
      int b = atoi(p2 + 1);
      curR = constrain(r, 0, 255);
      curG = constrain(g, 0, 255);
      curB = constrain(b, 0, 255);
      powerOn = true;
      curEffect = FX_SOLID;
      needsRender = true;
      break;
    }
    case 'B': {
      brightness = (uint8_t)constrain(atoi(arg), 0, 255);
      if (brightness > 0) powerOn = true;
      needsRender = true;
      break;
    }
    case 'E': {
      curEffect = parseEffect(arg);
      powerOn = true;
      needsRender = true;
      break;
    }
    case 'S': {
      fxSpeed = (uint8_t)constrain(atoi(arg), 1, 100);
      needsRender = true;
      break;
    }
    case 'I': {
      fxIntens = (uint8_t)constrain(atoi(arg), 1, 100);
      needsRender = true;
      break;
    }
    case 'N': {
      numLeds = (uint16_t)constrain(atoi(arg), 1, MAX_LEDS);
      needsRender = true;
      break;
    }
    case 'O': {
      bool wantRgb = (strcasecmp_P(arg, PSTR("RGB")) == 0);
      if (wantRgb != orderRgb) {
        orderRgb = wantRgb;
        strip.updateType((orderRgb ? NEO_RGB : NEO_GRB) + NEO_KHZ800);
        needsRender = true;
      }
      break;
    }
    case 'M': {
      maxMa = (uint16_t)constrain(atoi(arg), 500, 10000);
      needsRender = true;
      break;
    }
    case 'Z': {
      // Z,idx,start,end,r,g,b
      int vals[6];
      char* cur = arg;
      int count = 0;
      while (cur && count < 6) {
        vals[count++] = atoi(cur);
        cur = strchr(cur, ',');
        if (cur) cur++;
      }
      if (count == 6 && vals[0] >= 0 && vals[0] < MAX_SEGMENTS) {
        uint8_t idx = (uint8_t)vals[0];
        segments[idx].start = (uint16_t)constrain(vals[1], 0, MAX_LEDS - 1);
        segments[idx].end   = (uint16_t)constrain(vals[2], 0, MAX_LEDS - 1);
        segments[idx].r     = (uint8_t)constrain(vals[3], 0, 255);
        segments[idx].g     = (uint8_t)constrain(vals[4], 0, 255);
        segments[idx].b     = (uint8_t)constrain(vals[5], 0, 255);
        if (idx + 1 > segmentCount) segmentCount = idx + 1;
        needsRender = true;
      }
      break;
    }
    default:
      reply.println(F("ERR,BAD_CMD"));
      return;
  }

  printStatus(reply);
}

static void pollStream(Stream &in, char* buf, uint8_t &len) {
  while (in.available() > 0) {
    char c = (char)in.read();
    lastRxMs = millis();
    if (c == '\n' || c == '\r') {
      if (len > 0) {
        buf[len] = '\0';
        handleCommand(buf, in);
        len = 0;
      }
    } else if (len < CMD_BUF_SIZE - 1) {
      buf[len++] = c;
    }
  }
}

void setup() {
  Serial.begin(115200);
  btSerial.begin(9600);

  segments[0] = { 0, MAX_LEDS - 1, 255, 255, 255 };
  segmentCount = 1;

  strip.begin();
  strip.setBrightness(255); // Brightness & power-limiting handled cleanly in renderStrip()
  renderStrip();

  Serial.println(F("Lumina Arduino Uno + HC-05 v1.0.0 ready"));
  Serial.println(F("Default: 350 LEDs SOLID WHITE on D6 (4000mA power limiter)"));
  printStatus(Serial);
}

void loop() {
  // Always service USB Serial and HC-05 Bluetooth first
  pollStream(Serial, usbBuf, usbLen);
  pollStream(btSerial, btBuf, btLen);

  uint32_t now = millis();

  // Hold off strip.show() briefly while receiving bytes so SoftwareSerial never drops data
  if (now - lastRxMs < 110 && !needsRender) {
    return;
  }

  bool isStatic = (!powerOn || curEffect == FX_SOLID || curEffect == FX_SEGMENTS);
  if (isStatic) {
    if (needsRender || (now - lastStaticMs >= 1500)) {
      renderStrip();
      needsRender = false;
      lastStaticMs = now;
    }
  } else {
    // Dynamic animation at ~28 FPS (leaves >70% interrupt window open for HC-05 RX)
    uint16_t interval = 35;
    if (needsRender || (now - lastFrameMs >= interval)) {
      uint8_t step = 1 + (fxSpeed / 20);
      animPhase += step;
      renderStrip();
      needsRender = false;
      lastFrameMs = now;
    }
  }
}
