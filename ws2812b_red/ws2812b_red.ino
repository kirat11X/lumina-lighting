#include <Adafruit_NeoPixel.h>

// Pin connected to the WS2812B strip's DIN (Data In / Green) wire
#define LED_PIN     16     // GPIO 16 (labeled RX2 / G16 / 16 on most ESP32 boards)
#define NUM_LEDS    100    // Total number of LEDs on your strip
#define BRIGHTNESS  150    // 0 to 255 (~60% brightness, safe for 5V 5A supply)

// Most WS2812B strips use NEO_GRB.
// If your bulbs light up RED instead of GREEN, change NEO_GRB to NEO_RGB below.
Adafruit_NeoPixel strip(NUM_LEDS, LED_PIN, NEO_GRB + NEO_KHZ800);

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("WS2812B Green Strip Controller starting...");

  strip.begin();
  strip.setBrightness(BRIGHTNESS);

  // Set all 100 LEDs to solid GREEN (R=0, G=255, B=0)
  uint32_t green = strip.Color(0, 255, 0);
  strip.fill(green, 0, NUM_LEDS);
  strip.show();

  Serial.print("Set ");
  Serial.print(NUM_LEDS);
  Serial.print(" LEDs on GPIO ");
  Serial.print(LED_PIN);
  Serial.println(" to GREEN (0, 255, 0).");
}

void loop() {
  // Refresh every second so the strip stays solid green even if reconnected after boot
  strip.fill(strip.Color(0, 255, 0), 0, NUM_LEDS);
  strip.show();
  delay(1000);
}
