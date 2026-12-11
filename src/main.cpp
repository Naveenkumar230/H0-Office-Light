#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <ESPmDNS.h>
#include <Update.h>
#include <esp_task_wdt.h>
#include "esp_system.h"
#include <time.h>

// ============================================================
//  USER CONFIG — edit before flashing each device
// ============================================================
#define WIFI_SSID        "Guest-AIPL"
#define WIFI_PASSWORD    "Ctl2026@$"

// ── MQTT broker (EMQX Cloud, project Ho-Office-Lights) ───────
#define MQTT_HOST        "d26ff96f.ala.asia-southeast1.emqxsl.com"
#define MQTT_PORT        8883
#define MQTT_USERNAME    "Ho-Office-light"
#define MQTT_PASSWORD    "Naveen235623@@"

// ── EMQX CA certificate (DigiCert Global Root G2, valid until 2038) ──
static const char EMQX_CA_CERT[] PROGMEM = R"EOF(
-----BEGIN CERTIFICATE-----
MIIDjjCCAnagAwIBAgIQAzrx5qcRqaC7KGSxHQn65TANBgkqhkiG9w0BAQsFADBh
MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
d3cuZGlnaWNlcnQuY29tMSAwHgYDVQQDExdEaWdpQ2VydCBHbG9iYWwgUm9vdCBH
MjAeFw0xMzA4MDExMjAwMDBaFw0zODAxMTUxMjAwMDBaMGExCzAJBgNVBAYTAlVT
MRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMxGTAXBgNVBAsTEHd3dy5kaWdpY2VydC5j
b20xIDAeBgNVBAMTF0RpZ2lDZXJ0IEdsb2JhbCBSb290IEcyMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuzfNNNx7a8myaJCtSnX/RrohCgiN9RlUyfuI
2/Ou8jqJkTx65qsGGmvPrC3oXgkkRLpimn7Wo6h+4FR1IAWsULecYxpsMNzaHxmx
1x7e/dfgy5SDN67sH0NO3Xss0r0upS/kqbitOtSZpLYl6ZtrAGCSYP9PIUkY92eQ
q2EGnI/yuum06ZIya7XzV+hdG82MHauVBJVJ8zUtluNJbd134/tJS7SsVQepj5Wz
tCO7TG1F8PapspUwtP1MVYwnSlcUfIKdzXOS0xZKBgyMUNGPHgm+F6HmIcr9g+UQ
vIOlCsRnKPZzFBQ9RnbDhxSJITRNrw9FDKZJobq7nMWxM4MphQIDAQABo0IwQDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBhjAdBgNVHQ4EFgQUTiJUIBiV
5uNu5g/6+rkS7QYXjzkwDQYJKoZIhvcNAQELBQADggEBAGBnKJRvDkhj6zHd6mcY
1Yl9PMWLSn/pvtsrF9+wX3N3KjITOYFnQoQj8kVnNeyIv/iPsGEMNKSuIEyExtv4
NeF22d+mQrvHRAiGfzZ0JFrabA0UWTW98kndth/Jsw1HKj2ZL7tcu7XUIOGZX1NG
Fdtom/DzMNU+MeKNhJ7jitralj41E6Vf8PlwUHBHQRFXGU7Aj64GxJUTFy8bJZ91
8rGOmaFvE7FBcf6IKshPECBV1/MUReXgRPTqh5Uykw7+U0b6LJ3/iyK5S9kJRaTe
pLiaWN0bfVKfjllDiIGknibVb63dDcY3fe0Dkhvld1927jyNxF1WW6LZZm6zNTfl
MrY=
-----END CERTIFICATE-----
)EOF";

// ── OTA + local web control ──────────────────────────────────
#define OTA_PASSWORD     "ho-office-Light"     // ArduinoOTA + PlatformIO --auth
#define WEB_USER         "admin"             // /update /on /off /api/set /reset /restart
#define WEB_PASSWORD     "1234567890"     // set to "" to disable the login

// ── Fail-safe ────────────────────────────────────────────────
// After WiFi/MQTT has been down this long, channels that are OFF come back ON.
#define FAILSAFE_GRACE_MS            60000UL
// false = a deliberate OFF (dashboard / schedule) is respected even when offline
// true  = every OFF channel is forced ON after the grace period
#define FAILSAFE_OVERRIDES_USER_OFF  false

// ══════════════════════════════════════════════════════════════
//  DEVICE IDENTITY — uncomment ONLY ONE line before flashing
//  Format: AIPL/HighBay/<Floor>/Light_<N>
//  Each device (ESP32) drives a 3-channel relay = 3 lights.
//
//  Ground_floor : 2 devices     First_floor  : 6 devices
//  Second_floor : 14 devices    Third_floor  : 13 devices
//  Fourth_floor : 1 device                       (36 total)
// ══════════════════════════════════════════════════════════════

// ── GROUND FLOOR (2) ───────────────────────────────────────
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Ground_floor/Light_1";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Ground_floor/Light_2";

// ── FIRST FLOOR (6) ────────────────────────────────────────
// constexpr const char* DEVICE_ID = "AIPL/HighBay/First_floor/Light_1";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/First_floor/Light_2";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/First_floor/Light_3";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/First_floor/Light_4";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/First_floor/Light_5";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/First_floor/Light_6";

// ── SECOND FLOOR (14) ──────────────────────────────────────
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_1";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_2";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_3";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_4";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_5";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_6";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_7";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_8";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_9";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_10";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_11";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_12";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_13";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Second_floor/Light_14";

// ── THIRD FLOOR (13) ───────────────────────────────────────
constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_1";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_2";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_3";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_4";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_5";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_6";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_7";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_8";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_9";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_10";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_11";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_12";
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Third_floor/Light_13";

// ── FOURTH FLOOR (1) ───────────────────────────────────────
// constexpr const char* DEVICE_ID = "AIPL/HighBay/Fourth_floor/Light_1";

#define FIRMWARE_VERSION "v12.1"

// ============================================================
//  FLOOR TABLE (used to validate DEVICE_ID at boot)
// ============================================================
struct FloorInfo { const char* name; uint8_t maxLights; };
const FloorInfo FLOORS[] = {
  { "Ground_floor", 2  },
  { "First_floor",  6  },
  { "Second_floor", 14 },
  { "Third_floor",  13 },
  { "Fourth_floor", 1  },
};
const int FLOOR_TABLE_SIZE = sizeof(FLOORS) / sizeof(FLOORS[0]);

// Filled in at boot by parseDeviceId()
int   FLOOR_INDEX   = -1;   // 0..4
int   LIGHT_NUMBER  = 0;    // 1..maxLights
char  FLOOR_NAME[20]  = ""; // "Ground_floor"
char  FLOOR_SLUG[20]  = ""; // "ground_floor"  (lower-case, used in MQTT)
char  OTA_HOSTNAME[40] = "";// "aipl-ground-floor-l1"

// ============================================================
//  AP MODE
// ============================================================
char            AP_SSID[40] = "Light-Setup";   // rebuilt at boot from DEVICE_ID
char            AP_PASSWORD[40] = "12345678";   // rebuilt at boot from DEVICE_ID
const IPAddress AP_IP(192, 168, 4, 1);
const IPAddress AP_GW(192, 168, 4, 1);
const IPAddress AP_SUB(255, 255, 255, 0);

// ============================================================
//  HARDWARE — 3-CHANNEL RELAY MODULE (ACTIVE LOW)
// ============================================================
const int NUM_CH = 3;
const int RELAY_PINS[NUM_CH] = { 26, 27, 25 };   // CH1, CH2, CH3
const int RELAY_ON  = LOW;
const int RELAY_OFF = HIGH;

const float WATTAGE = 150.0f;   // per channel (one light per channel)
const float VOLTAGE = 120.0f;

// ============================================================
//  MQTT TOPICS  (example: Second_floor / Light_5)
//   aipl/second_floor/light5/relay1/command   (single channel)
//   aipl/second_floor/light5/relay1/state
//   aipl/second_floor/light5/command          (all 3 channels of this device)
//   aipl/second_floor/light5/telemetry        (whole device, JSON)
//   aipl/second_floor/light5/status           (online / offline, LWT)
//   aipl/second_floor/command                 (every device on the floor)
//   aipl/all/command                          (whole building)
// ============================================================
char TOPIC_BASE[64];
char TOPIC_CMD_CH[NUM_CH][96];
char TOPIC_STATE_CH[NUM_CH][96];
char TOPIC_CMD_DEV[96];
char TOPIC_CMD_FLOOR[64];
char TOPIC_CMD_ALL[] = "aipl/all/command";
char TOPIC_TELE[96];
char TOPIC_STATUS[96];

// ============================================================
//  INTERVALS
// ============================================================
const unsigned long TELE_INTERVAL   = 5000;
const unsigned long WIFI_CHECK_MS   = 10000;
const unsigned long PERSIST_MS      = 600000UL;   // save ON-time every 10 min
const unsigned long WDT_TIMEOUT_S   = 30;

// ============================================================
//  STATE (one entry per relay channel)
// ============================================================
bool          relayState[NUM_CH];
bool          userForcedOff[NUM_CH];     // true when user explicitly commanded OFF
unsigned long relayOnStart[NUM_CH];
unsigned long totalOnSeconds[NUM_CH];

bool          apMode          = true;
bool          otaBusy         = false;   // true while a firmware update is running

Preferences   prefs;
String        savedSSID       = "";
String        savedPass       = "";

unsigned long sessionStartMs  = 0;
unsigned long lastTelemetryMs = 0;
unsigned long lastWiFiCheckMs = 0;
unsigned long lastPersistMs   = 0;
unsigned long offlineSinceMs  = 0;

WiFiClientSecure tlsClient;
PubSubClient     mqtt(tlsClient);
WebServer        server(80);

// ============================================================
//  FORWARD DECLARATIONS
// ============================================================
bool          parseDeviceId();
void          setRelay(int ch, bool state, bool saveToFlash = true);
void          setAllRelays(bool state);
void          forceRelay(int ch, bool state);
void          saveRelayState(int ch, bool s);
bool          loadRelayState(int ch);
void          saveOnTime(int ch, unsigned long s);
unsigned long loadOnTime(int ch);
unsigned long getOnSeconds(int ch);
unsigned long getOffSeconds(int ch);
float         getKwh(int ch);
void          persistOnTimes();
void          publishTelemetry();
void          publishState(int ch);
void          publishAllStates();
void          mqttCallback(char* topic, byte* payload, unsigned int len);
void          mqttReconnect();
void          setupMQTT();
void          setupOTA();
void          startAPMode();
void          setupWebServer();
void          checkWiFiHealth();
void          failSafeCheck();
void          syncClock();
String        getStatusJson();

// ============================================================
//  DEVICE ID PARSING  "AIPL/HighBay/Second_floor/Light_5"
// ============================================================
bool parseDeviceId() {
  const char* prefix = "AIPL/HighBay/";
  size_t plen = strlen(prefix);
  if (strncmp(DEVICE_ID, prefix, plen) != 0) return false;

  const char* floorStart = DEVICE_ID + plen;
  const char* slash = strchr(floorStart, '/');
  if (!slash) return false;

  size_t flen = slash - floorStart;
  if (flen == 0 || flen >= sizeof(FLOOR_NAME)) return false;
  memcpy(FLOOR_NAME, floorStart, flen);
  FLOOR_NAME[flen] = '\0';

  for (int i = 0; i < FLOOR_TABLE_SIZE; i++) {
    if (strcmp(FLOOR_NAME, FLOORS[i].name) == 0) { FLOOR_INDEX = i; break; }
  }
  if (FLOOR_INDEX < 0) return false;

  const char* lightTag = strstr(slash, "/Light_");
  if (!lightTag) return false;
  LIGHT_NUMBER = atoi(lightTag + 7);
  if (LIGHT_NUMBER < 1 || LIGHT_NUMBER > FLOORS[FLOOR_INDEX].maxLights) return false;

  for (size_t i = 0; i <= flen; i++) FLOOR_SLUG[i] = tolower((unsigned char)FLOOR_NAME[i]);

  // mDNS / OTA hostname: letters, digits and '-' only
  char slugDash[20];
  for (size_t i = 0; i <= flen; i++) slugDash[i] = (FLOOR_SLUG[i] == '_') ? '-' : FLOOR_SLUG[i];
  snprintf(OTA_HOSTNAME, sizeof(OTA_HOSTNAME), "aipl-%s-l%d", slugDash, LIGHT_NUMBER);
  return true;
}

// ============================================================
//  CLOCK (NTP) — lets the TLS stack check the certificate dates
// ============================================================
void syncClock() {
  configTime(19800, 0, "pool.ntp.org", "time.google.com");   // IST = UTC+5:30
  Serial.print("[TIME] Syncing clock");
  time_t now = time(nullptr);
  int tries = 0;
  while (now < 1700000000 && tries < 20) {   // wait up to ~10 s
    delay(500);
    Serial.print(".");
    esp_task_wdt_reset();
    now = time(nullptr);
    tries++;
  }
  Serial.println();
  if (now >= 1700000000) Serial.printf("[TIME] OK (epoch %ld)\n", (long)now);
  else Serial.println("[TIME] Not synced yet (continuing)");
}

// ============================================================
//  PREFERENCES (per channel)
// ============================================================
void saveRelayState(int ch, bool s) {
  char key[6]; snprintf(key, sizeof(key), "r%d", ch);
  prefs.begin("ls", false); prefs.putBool(key, s); prefs.end();
}
bool loadRelayState(int ch) {
  char key[6]; snprintf(key, sizeof(key), "r%d", ch);
  prefs.begin("ls", true); bool s = prefs.getBool(key, true); prefs.end(); return s;
}
void saveOnTime(int ch, unsigned long s) {
  char key[6]; snprintf(key, sizeof(key), "t%d", ch);
  prefs.begin("ot", false); prefs.putULong(key, s); prefs.end();
}
unsigned long loadOnTime(int ch) {
  char key[6]; snprintf(key, sizeof(key), "t%d", ch);
  prefs.begin("ot", true); unsigned long t = prefs.getULong(key, 0); prefs.end(); return t;
}

// ============================================================
//  TIME HELPERS
// ============================================================
unsigned long getOnSeconds(int ch) {
  unsigned long s = totalOnSeconds[ch];
  if (relayState[ch] && relayOnStart[ch] > 0)
    s += (millis() - relayOnStart[ch]) / 1000;
  return s;
}
unsigned long getOffSeconds(int ch) {
  unsigned long up = (millis() - sessionStartMs) / 1000;
  unsigned long on = getOnSeconds(ch);
  return (up > on) ? (up - on) : 0;
}
float getKwh(int ch) {
  return (WATTAGE / 1000.0f) * (getOnSeconds(ch) / 3600.0f);
}

// Fold running ON-time into the stored total and write it to flash
// (called every 10 min and right before an OTA update, so a power cut loses little)
void persistOnTimes() {
  for (int i = 0; i < NUM_CH; i++) {
    if (relayState[i] && relayOnStart[i] > 0) {
      totalOnSeconds[i] += (millis() - relayOnStart[i]) / 1000;
      relayOnStart[i] = millis();
    }
    saveOnTime(i, totalOnSeconds[i]);
  }
}

// ============================================================
//  STATUS JSON
// ============================================================
String getStatusJson() {
  StaticJsonDocument<768> doc;
  doc["device_id"] = DEVICE_ID;
  doc["floor"]     = FLOOR_NAME;
  doc["light"]     = LIGHT_NUMBER;
  doc["firmware"]  = FIRMWARE_VERSION;
  doc["rssi"]      = WiFi.RSSI();
  doc["ip"]        = WiFi.localIP().toString();
  doc["mqtt"]      = mqtt.connected();
  JsonArray chs = doc.createNestedArray("channels");
  for (int i = 0; i < NUM_CH; i++) {
    JsonObject o = chs.createNestedObject();
    o["relay"]          = i + 1;
    o["state"]          = relayState[i];
    o["userForcedOff"]  = userForcedOff[i];
    o["on_seconds"]     = getOnSeconds(i);
    o["off_seconds"]    = getOffSeconds(i);
    o["kwh"]            = getKwh(i);
  }
  String out;
  serializeJson(doc, out);
  return out;
}

// ============================================================
//  FORCE RELAY — raw GPIO only, no MQTT publish (fail-safe path)
// ============================================================
void forceRelay(int ch, bool state) {
  if (state && userForcedOff[ch] && !FAILSAFE_OVERRIDES_USER_OFF) {
    Serial.printf("[FAIL-SAFE] CH%d skipped — user commanded OFF\n", ch + 1);
    return;
  }

  if (!relayState[ch] && state) relayOnStart[ch] = millis();
  if (relayState[ch] && !state && relayOnStart[ch] > 0) {
    totalOnSeconds[ch] += (millis() - relayOnStart[ch]) / 1000;
    saveOnTime(ch, totalOnSeconds[ch]);
    relayOnStart[ch] = 0;
  }
  relayState[ch] = state;
  digitalWrite(RELAY_PINS[ch], state ? RELAY_ON : RELAY_OFF);
  Serial.printf("[FORCE] CH%d %s (fail-safe)\n", ch + 1, state ? "ON" : "OFF");
}

// ============================================================
//  SET RELAY — normal controlled state change + MQTT publish
// ============================================================
void setRelay(int ch, bool state, bool saveToFlash) {
  if (ch < 0 || ch >= NUM_CH) return;

  userForcedOff[ch] = !state;

  if (relayState[ch] == state) return;

  if (relayState[ch] && !state && relayOnStart[ch] > 0) {
    totalOnSeconds[ch] += (millis() - relayOnStart[ch]) / 1000;
    saveOnTime(ch, totalOnSeconds[ch]);
    relayOnStart[ch] = 0;
  }
  if (!relayState[ch] && state) relayOnStart[ch] = millis();

  relayState[ch] = state;
  digitalWrite(RELAY_PINS[ch], state ? RELAY_ON : RELAY_OFF);
  Serial.printf("[RELAY] CH%d %s  pin%d=%s\n",
                ch + 1, state ? "ON" : "OFF",
                RELAY_PINS[ch], state ? "LOW" : "HIGH");

  if (saveToFlash) saveRelayState(ch, state);

  if (!apMode && mqtt.connected()) publishState(ch);
}

void setAllRelays(bool state) {
  for (int i = 0; i < NUM_CH; i++) setRelay(i, state);
  if (!apMode && mqtt.connected()) publishTelemetry();
}

// ============================================================
//  FAIL-SAFE — WiFi / MQTT down for longer than the grace period
// ============================================================
void failSafeCheck() {
  if (otaBusy) return;
  bool online = !apMode && WiFi.status() == WL_CONNECTED && mqtt.connected();
  if (online) { offlineSinceMs = 0; return; }
  if (offlineSinceMs == 0) { offlineSinceMs = millis(); if (offlineSinceMs == 0) offlineSinceMs = 1; }
  if (millis() - offlineSinceMs < FAILSAFE_GRACE_MS) return;

  for (int i = 0; i < NUM_CH; i++) {
    if (!relayState[i] && (FAILSAFE_OVERRIDES_USER_OFF || !userForcedOff[i])) {
      Serial.printf("[FAIL-SAFE] offline > grace -> forcing CH%d ON\n", i + 1);
      forceRelay(i, true);
    }
  }
}

// ============================================================
//  MQTT PUBLISH
// ============================================================
void publishState(int ch) {
  if (!mqtt.connected()) return;
  mqtt.publish(TOPIC_STATE_CH[ch], relayState[ch] ? "ON" : "OFF", true);
}

void publishAllStates() {
  for (int i = 0; i < NUM_CH; i++) publishState(i);
}

void publishTelemetry() {
  if (!mqtt.connected()) return;
  StaticJsonDocument<1024> doc;
  doc["device_id"]    = DEVICE_ID;
  doc["floor"]        = FLOOR_NAME;
  doc["light"]        = LIGHT_NUMBER;
  doc["rssi"]         = WiFi.RSSI();
  doc["ip"]           = WiFi.localIP().toString();
  doc["uptime_s"]     = (millis() - sessionStartMs) / 1000;
  doc["firmware"]     = FIRMWARE_VERSION;
  doc["wattage"]      = WATTAGE;
  doc["voltage"]      = VOLTAGE;
  doc["current_amps"] = WATTAGE / VOLTAGE;

  float totalKwh = 0;
  JsonArray chs = doc.createNestedArray("channels");
  for (int i = 0; i < NUM_CH; i++) {
    JsonObject o = chs.createNestedObject();
    o["relay"]       = i + 1;
    o["state"]       = relayState[i];
    o["on_seconds"]  = getOnSeconds(i);
    o["off_seconds"] = getOffSeconds(i);
    o["kwh_used"]    = getKwh(i);
    totalKwh += getKwh(i);
  }
  doc["total_kwh"] = totalKwh;

  char buf[1024];
  serializeJson(doc, buf);
  mqtt.publish(TOPIC_TELE, buf);
}

// ============================================================
//  MQTT CALLBACK
// ============================================================
void mqttCallback(char* topic, byte* payload, unsigned int len) {
  String topicStr = String(topic);
  String msg = "";
  for (unsigned int i = 0; i < len; i++) msg += (char)payload[i];
  msg.trim();

  bool desired = (msg == "ON" || msg == "on" || msg == "1" || msg == "true");
  Serial.printf("[MQTT RX] %s -> %s\n", topic, desired ? "ON" : "OFF");

  // Single channel
  for (int i = 0; i < NUM_CH; i++) {
    if (topicStr == String(TOPIC_CMD_CH[i])) {
      setRelay(i, desired);
      publishTelemetry();
      return;
    }
  }

  // Whole device / whole floor / whole building -> all 3 channels
  if (topicStr == String(TOPIC_CMD_DEV)   ||
      topicStr == String(TOPIC_CMD_FLOOR) ||
      topicStr == String(TOPIC_CMD_ALL)) {
    setAllRelays(desired);
  }
}

// ============================================================
//  MQTT RECONNECT
// ============================================================
void mqttReconnect() {
  if (mqtt.connected() || apMode || otaBusy) return;
  if (WiFi.status() != WL_CONNECTED) return;
  static unsigned long lastTry = 0;
  if (millis() - lastTry < 5000) return;
  lastTry = millis();

  char clientId[48];
  snprintf(clientId, sizeof(clientId), "aipl-f%d-l%d-%04X",
           FLOOR_INDEX, LIGHT_NUMBER, (uint16_t)(ESP.getEfuseMac() & 0xFFFF));

  Serial.printf("[MQTT] Connecting as %s ...", clientId);

  esp_task_wdt_reset();
  // Last Will: broker publishes "offline" on the status topic if we vanish
  bool mqttOk = mqtt.connect(clientId,
                             MQTT_USERNAME, MQTT_PASSWORD,
                             TOPIC_STATUS, 1, true, "offline");
  esp_task_wdt_reset();

  if (mqttOk) {
    Serial.println(" OK");
    for (int i = 0; i < NUM_CH; i++) mqtt.subscribe(TOPIC_CMD_CH[i], 1);
    mqtt.subscribe(TOPIC_CMD_DEV,   1);
    mqtt.subscribe(TOPIC_CMD_FLOOR, 1);
    mqtt.subscribe(TOPIC_CMD_ALL,   1);
    Serial.println("[MQTT] Subscribed");
    mqtt.publish(TOPIC_STATUS, "online", true);
    publishAllStates();
    publishTelemetry();
  } else {
    // rc=-2 TLS/cert/network, rc=4 bad user/pass, rc=5 not authorized
    Serial.printf(" FAIL rc=%d\n", mqtt.state());
  }
}

void setupMQTT() {
  snprintf(TOPIC_BASE, sizeof(TOPIC_BASE), "aipl/%s/light%d", FLOOR_SLUG, LIGHT_NUMBER);

  for (int i = 0; i < NUM_CH; i++) {
    snprintf(TOPIC_CMD_CH[i],   sizeof(TOPIC_CMD_CH[i]),   "%s/relay%d/command", TOPIC_BASE, i + 1);
    snprintf(TOPIC_STATE_CH[i], sizeof(TOPIC_STATE_CH[i]), "%s/relay%d/state",   TOPIC_BASE, i + 1);
  }
  snprintf(TOPIC_CMD_DEV,   sizeof(TOPIC_CMD_DEV),   "%s/command",   TOPIC_BASE);
  snprintf(TOPIC_TELE,      sizeof(TOPIC_TELE),      "%s/telemetry", TOPIC_BASE);
  snprintf(TOPIC_STATUS,    sizeof(TOPIC_STATUS),    "%s/status",    TOPIC_BASE);
  snprintf(TOPIC_CMD_FLOOR, sizeof(TOPIC_CMD_FLOOR), "aipl/%s/command", FLOOR_SLUG);

  Serial.println("[MQTT] Topics:");
  for (int i = 0; i < NUM_CH; i++) {
    Serial.printf("  CMD  CH%d   : %s\n", i + 1, TOPIC_CMD_CH[i]);
    Serial.printf("  STATE CH%d  : %s\n", i + 1, TOPIC_STATE_CH[i]);
  }
  Serial.printf("  CMD device : %s\n", TOPIC_CMD_DEV);
  Serial.printf("  CMD floor  : %s\n", TOPIC_CMD_FLOOR);
  Serial.printf("  CMD all    : %s\n", TOPIC_CMD_ALL);
  Serial.printf("  TELE       : %s\n", TOPIC_TELE);
  Serial.printf("  STATUS     : %s\n", TOPIC_STATUS);

  tlsClient.setCACert(EMQX_CA_CERT);   // verifies the EMQX Cloud server certificate
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(mqttCallback);
  mqtt.setBufferSize(1280);
  mqtt.setKeepAlive(30);
  mqtt.setSocketTimeout(10);

  mqttReconnect();
}

// ============================================================
//  OTA (network push from PlatformIO / Arduino IDE)
//  Browser upload is available at http://<device-ip>/update
// ============================================================
void setupOTA() {
  ArduinoOTA.setHostname(OTA_HOSTNAME);
  ArduinoOTA.setPassword(OTA_PASSWORD);

  ArduinoOTA.onStart([]() {
    otaBusy = true;
    persistOnTimes();
    Serial.printf("[OTA] Start (%s)\n",
                  ArduinoOTA.getCommand() == U_FLASH ? "firmware" : "filesystem");
  });
  ArduinoOTA.onProgress([](unsigned int done, unsigned int total) {
    esp_task_wdt_reset();
    static unsigned int lastPct = 101;
    unsigned int pct = total ? (done * 100U) / total : 0;
    if (pct != lastPct && pct % 10 == 0) { lastPct = pct; Serial.printf("[OTA] %u%%\n", pct); }
  });
  ArduinoOTA.onEnd([]() { Serial.println("[OTA] Done, rebooting"); });
  ArduinoOTA.onError([](ota_error_t e) {
    otaBusy = false;
    Serial.printf("[OTA] Error %u\n", (unsigned)e);
  });
  ArduinoOTA.begin();
  Serial.printf("[OTA] Ready as %s.local\n", OTA_HOSTNAME);
}


// "Ground_floor" + Light 1  ->  "Light-Setup-Groundfloor-Light1"
void buildApSsid() {
  char floorClean[20];
  size_t j = 0;
  for (size_t i = 0; FLOOR_NAME[i] && j < sizeof(floorClean) - 1; i++) {
    if (FLOOR_NAME[i] != '_') floorClean[j++] = FLOOR_NAME[i];   // drop the underscore
  }
  floorClean[j] = '\0';
  snprintf(AP_SSID, sizeof(AP_SSID), "Light-Setup-%s-Light%d", floorClean, LIGHT_NUMBER);
}

// ============================================================
//  AP MODE
// ============================================================
void startAPMode() {
  buildApSsid();
  WiFi.mode(WIFI_AP);
  WiFi.softAPConfig(AP_IP, AP_GW, AP_SUB);
  WiFi.softAP(AP_SSID, AP_PASSWORD);
  Serial.printf("[AP] SSID: %s  |  Password: %s\n", AP_SSID, AP_PASSWORD);
  Serial.println("[AP] Started @ " + WiFi.softAPIP().toString());
  for (int i = 0; i < NUM_CH; i++) forceRelay(i, true);
  Serial.println("[FAIL-SAFE] AP mode -> lights ON");
}

// ============================================================
//  WiFi HEALTH CHECK (non-blocking)
// ============================================================
void checkWiFiHealth() {
  if (apMode || otaBusy) return;
  if (millis() - lastWiFiCheckMs < WIFI_CHECK_MS) return;
  lastWiFiCheckMs = millis();

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[WiFi] Disconnected — retrying");
    WiFi.disconnect();
    WiFi.begin(savedSSID.c_str(), savedPass.c_str());
  }
}

// ============================================================
//  WEB SERVER
//   GET  /                       status JSON (or setup page in AP mode)
//   GET  /api/status             status JSON
//   POST /api/set   ch=1|2|3|0   state=1|0   (ch=0 or omitted = all)      [login]
//   GET  /on?ch=2   /off?ch=2    (ch omitted = all channels)               [login]
//   GET  /update                 browser firmware upload                   [login]
//   GET  /reset  /restart                                                  [login]
// ============================================================
static bool webAuth() {
  if (strlen(WEB_PASSWORD) == 0) return true;
  if (server.authenticate(WEB_USER, WEB_PASSWORD)) return true;
  server.requestAuthentication(BASIC_AUTH, "AIPL Light");
  return false;
}

static int argChannel() {
  if (!server.hasArg("ch")) return 0;
  int c = server.arg("ch").toInt();
  return (c >= 0 && c <= NUM_CH) ? c : -1;
}

static void applyWebCommand(int ch, bool state) {
  if (ch == 0) setAllRelays(state);
  else         setRelay(ch - 1, state);
  if (!apMode && mqtt.connected()) publishTelemetry();
}

static bool updateAuthed = false;

void setupWebServer() {

  server.on("/", HTTP_GET, []() {
    if (apMode) {
      String page =
        "<!DOCTYPE html><html><head>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'/>"
        "<style>"
        "*{box-sizing:border-box}"
        "body{font-family:sans-serif;background:#06090d;color:#dde4ee;"
        "display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}"
        ".c{background:#0e151e;border:1px solid #182030;border-radius:16px;padding:32px;max-width:380px;width:100%}"
        "h2{margin-bottom:20px;color:#f5c800;letter-spacing:3px}"
        "label{font-size:12px;color:#4a6070;display:block;margin-bottom:4px;margin-top:12px}"
        "input{width:100%;padding:10px;background:#0b1018;border:1px solid #182030;"
        "border-radius:8px;font-size:14px;color:#dde4ee}"
        "button{width:100%;margin-top:20px;padding:12px;background:#f5c800;"
        "color:#06090d;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer}"
        ".note{margin-top:14px;font-size:11px;color:#334455;text-align:center}"
        "</style></head><body><div class='c'>"
        "<h2>AIPL SETUP</h2>"
        "<form action='/save' method='POST'>"
        "<label>WiFi SSID</label>"
        "<input type='text' name='ssid' required placeholder='Network name'/>"
        "<label>Password</label>"
        "<input type='password' name='password' placeholder='WiFi password'/>"
        "<button type='submit'>Save &amp; Connect</button>"
        "</form>"
        "<p class='note'>" + String(FLOOR_NAME) +
        " &middot; Light " + String(LIGHT_NUMBER) +
        " &middot; 3-CH &middot; " + String(FIRMWARE_VERSION) + "</p>"
        "</div></body></html>";
      server.send(200, "text/html", page);
    } else {
      server.send(200, "application/json", getStatusJson());
    }
  });

  server.on("/save", HTTP_POST, []() {
    if (!apMode && !webAuth()) return;   // in AP setup mode this stays open
    prefs.begin("wifi", false);
    prefs.putString("ssid",     server.arg("ssid"));
    prefs.putString("password", server.arg("password"));
    prefs.end();
    server.send(200, "text/html",
      "<html><body style='font-family:sans-serif;text-align:center;"
      "padding:40px;background:#06090d;color:#f5c800'>"
      "<h2>&#10003; Saved! Restarting...</h2></body></html>");
    delay(2000);
    ESP.restart();
  });

  server.on("/api/status", HTTP_GET, []() {
    server.send(200, "application/json", getStatusJson());
  });

  server.on("/api/set", HTTP_POST, []() {
    if (!webAuth()) return;
    if (apMode) { server.send(403, "application/json", "{\"error\":\"AP mode\"}"); return; }
    int ch = argChannel();
    if (ch < 0) { server.send(400, "application/json", "{\"error\":\"bad channel\"}"); return; }
    bool desired = (server.arg("state") == "1" || server.arg("state") == "true");
    applyWebCommand(ch, desired);
    server.send(200, "application/json", getStatusJson());
  });

  server.on("/on", HTTP_GET, []() {
    if (!webAuth()) return;
    int ch = argChannel();
    if (ch < 0) { server.send(400, "text/plain", "Bad channel"); return; }
    applyWebCommand(ch, true);
    server.send(200, "text/plain", ch == 0 ? "All channels ON" : "Channel ON");
  });
  server.on("/off", HTTP_GET, []() {
    if (!webAuth()) return;
    int ch = argChannel();
    if (ch < 0) { server.send(400, "text/plain", "Bad channel"); return; }
    applyWebCommand(ch, false);
    server.send(200, "text/plain", ch == 0 ? "All channels OFF" : "Channel OFF");
  });

  server.on("/reset", HTTP_GET, []() {
    if (!webAuth()) return;
    prefs.begin("wifi", false); prefs.clear(); prefs.end();
    server.send(200, "text/plain", "Cleared. Restarting...");
    delay(1000); ESP.restart();
  });
  server.on("/restart", HTTP_GET, []() {
    if (!webAuth()) return;
    server.send(200, "text/plain", "Restarting...");
    delay(500); ESP.restart();
  });

  // ── Browser OTA: upload a firmware .bin ────────────────────
  server.on("/update", HTTP_GET, []() {
    if (!webAuth()) return;
    String page =
      "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'/>"
      "<style>body{font-family:sans-serif;background:#06090d;color:#dde4ee;display:flex;"
      "align-items:center;justify-content:center;min-height:100vh;margin:0}"
      ".c{background:#0e151e;border:1px solid #182030;border-radius:16px;padding:32px;max-width:380px;width:100%}"
      "h2{color:#f5c800;letter-spacing:2px;margin-top:0}"
      "input,button{width:100%;margin-top:14px;padding:10px;border-radius:8px;font-size:14px}"
      "button{background:#f5c800;color:#06090d;border:none;font-weight:700;cursor:pointer}"
      ".n{font-size:11px;color:#4a6070;margin-top:14px}</style></head><body><div class='c'>"
      "<h2>FIRMWARE UPDATE</h2>"
      "<form method='POST' action='/update' enctype='multipart/form-data'>"
      "<input type='file' name='firmware' accept='.bin' required/>"
      "<button type='submit'>Upload &amp; Reboot</button></form>"
      "<p class='n'>" + String(OTA_HOSTNAME) + " &middot; running " + String(FIRMWARE_VERSION) + "</p>"
      "</div></body></html>";
    server.send(200, "text/html", page);
  });

  server.on("/update", HTTP_POST,
    []() {   // runs after the upload finishes
      if (!updateAuthed) { server.send(401, "text/plain", "Unauthorized"); return; }
      updateAuthed = false;
      bool ok = !Update.hasError();
      server.send(200, "text/plain", ok ? "Update OK. Rebooting..." : "Update FAILED");
      delay(500);
      if (ok) ESP.restart();
      otaBusy = false;
    },
    []() {   // runs for every chunk of the upload
      HTTPUpload& up = server.upload();
      if (up.status == UPLOAD_FILE_START) {
        updateAuthed = (strlen(WEB_PASSWORD) == 0) || server.authenticate(WEB_USER, WEB_PASSWORD);
        if (!updateAuthed) return;
        otaBusy = true;
        persistOnTimes();
        Serial.printf("[OTA-WEB] Start: %s\n", up.filename.c_str());
        if (!Update.begin(UPDATE_SIZE_UNKNOWN)) Update.printError(Serial);
      } else if (!updateAuthed) {
        return;
      } else if (up.status == UPLOAD_FILE_WRITE) {
        esp_task_wdt_reset();
        if (Update.write(up.buf, up.currentSize) != up.currentSize) Update.printError(Serial);
      } else if (up.status == UPLOAD_FILE_END) {
        if (Update.end(true)) Serial.printf("[OTA-WEB] Done: %u bytes\n", (unsigned)up.totalSize);
        else Update.printError(Serial);
      } else if (up.status == UPLOAD_FILE_ABORTED) {
        Update.abort();
        otaBusy = false;
        Serial.println("[OTA-WEB] Aborted");
      }
    });
}

// ============================================================
//  WATCHDOG (works on Arduino-ESP32 core 2.x and 3.x)
// ============================================================
static void initWatchdog() {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_task_wdt_config_t cfg = {
    .timeout_ms     = WDT_TIMEOUT_S * 1000,
    .idle_core_mask = 0,
    .trigger_panic  = true,
  };
  if (esp_task_wdt_init(&cfg) == ESP_ERR_INVALID_STATE) esp_task_wdt_reconfigure(&cfg);
#else
  esp_task_wdt_init(WDT_TIMEOUT_S, true);
#endif
  esp_task_wdt_add(NULL);
}

// ============================================================
//  SETUP
// ============================================================
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.printf("[BOOT] Reset reason: %d\n", esp_reset_reason());

  // Set relay pins to a known level BEFORE enabling output (avoids glitch)
  for (int i = 0; i < NUM_CH; i++) {
    digitalWrite(RELAY_PINS[i], RELAY_ON);
    pinMode(RELAY_PINS[i], OUTPUT);
    digitalWrite(RELAY_PINS[i], RELAY_ON);
    relayState[i]     = true;
    userForcedOff[i]  = false;
    relayOnStart[i]   = 0;
    totalOnSeconds[i] = 0;
  }

  // Validate DEVICE_ID
  if (!parseDeviceId()) {
    Serial.println("[ERROR] Invalid DEVICE_ID or light number out of range for this floor!");
    Serial.printf ("[ERROR] DEVICE_ID = %s\n", DEVICE_ID);
    Serial.println("[ERROR] All relays left ON (fail-safe). Fix DEVICE_ID and reflash.");
    while (true) { delay(1000); }
  }

  Serial.println("\n=================================================");
  Serial.printf ("  AIPL High Bay %s  (3-channel relay)\n", FIRMWARE_VERSION);
  Serial.printf ("  %s  |  Light %d of %d\n", FLOOR_NAME, LIGHT_NUMBER, FLOORS[FLOOR_INDEX].maxLights);
  Serial.printf ("  ID: %s\n", DEVICE_ID);
  Serial.printf ("  Host: %s\n", OTA_HOSTNAME);
  Serial.println("  Relay : 3-CH module (ACTIVE LOW)");
  Serial.println("  Broker: EMQX Cloud (TLS 8883)");
  Serial.println("  Fail-safe : ON after WiFi/MQTT outage (grace period)");
  Serial.println("=================================================\n");

  initWatchdog();
  sessionStartMs = millis();

  // Restore last user-commanded state for each channel from flash
  for (int i = 0; i < NUM_CH; i++) {
    relayState[i]     = loadRelayState(i);
    userForcedOff[i]  = !relayState[i];
    totalOnSeconds[i] = loadOnTime(i);
    digitalWrite(RELAY_PINS[i], relayState[i] ? RELAY_ON : RELAY_OFF);
    if (relayState[i]) relayOnStart[i] = millis();

    Serial.printf("[BOOT] CH%d restored -> %s  GPIO%d=%s\n",
                  i + 1,
                  relayState[i] ? "ON" : "OFF",
                  RELAY_PINS[i],
                  relayState[i] ? "LOW(RELAY_ON)" : "HIGH(RELAY_OFF)");
  }

  // Load WiFi credentials
  prefs.begin("wifi", false);
  savedSSID = prefs.getString("ssid", WIFI_SSID);
  savedPass = prefs.getString("password", WIFI_PASSWORD);
  prefs.end();

  // Connect WiFi
  if (savedSSID.length() > 0) {
    WiFi.mode(WIFI_STA);
    WiFi.setHostname(OTA_HOSTNAME);
    WiFi.persistent(true);
    WiFi.setAutoReconnect(true);
    WiFi.begin(savedSSID.c_str(), savedPass.c_str());
    Serial.print("[WiFi] Connecting to: " + savedSSID);

    int tries = 0;
    while (WiFi.status() != WL_CONNECTED && tries < 40) {
      delay(500); Serial.print("."); tries++;
      esp_task_wdt_reset();
    }
    Serial.println();

    if (WiFi.status() == WL_CONNECTED) {
      apMode = false;
      Serial.println("[WiFi] Connected! IP: " + WiFi.localIP().toString());
      syncClock();     // needed so the TLS certificate dates can be checked
      setupMQTT();
    } else {
      Serial.println("[WiFi] Failed — AP mode");
      startAPMode();
    }
  } else {
    Serial.println("[WiFi] No credentials — AP mode");
    startAPMode();
  }

  setupOTA();          // works in both STA and AP mode
  setupWebServer();
  server.begin();
  Serial.println("[HTTP] Server ready on port 80");
  Serial.println("[READY] Waiting for MQTT commands.\n");
}

// ============================================================
//  LOOP
// ============================================================
void loop() {
  esp_task_wdt_reset();
  ArduinoOTA.handle();
  server.handleClient();
  checkWiFiHealth();
  failSafeCheck();

  if (millis() - lastPersistMs >= PERSIST_MS) {
    lastPersistMs = millis();
    persistOnTimes();
  }

  if (!apMode && !otaBusy) {
    if (!mqtt.connected()) {
      mqttReconnect();
    } else {
      mqtt.loop();
    }

    if (millis() - lastTelemetryMs >= TELE_INTERVAL) {
      lastTelemetryMs = millis();
      publishTelemetry();
    }
  }
}