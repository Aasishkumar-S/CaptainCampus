# ESP32 GPS Tracker Hardware Setup & Deployment Guide

This guide describes how to wire, flash, and deploy physical ESP32 GPS tracking hardware inside campus shuttle buses to stream real-time coordinates to Captain Campus.

---

## 1. Required Components

| Component | Purpose | Recommended Model |
|---|---|---|
| **Microcontroller** | Processing & transmission | ESP32 DevKit V1 (30-pin or 38-pin) |
| **GPS Receiver** | GPS/GLONASS positioning | u-blox NEO-6M or NEO-M8N with patch antenna |
| **Power Supply** | Step down vehicle 12V/24V to 5V | 12V-to-5V 3A DC Buck Converter with micro-USB |
| **Status LEDs** | Diagnostic indicators | 3x 5mm LEDs (Blue, Green, Red) + 330Ω resistors |
| **Enclosure** | Vehicle mounting | Weatherproof ABS plastic enclosure |

---

## 2. Wiring & Pinout Diagram

Connect the ESP32 and NEO-6M GPS module:

```
ESP32 DevKit V1               NEO-6M GPS Module
-----------------             -----------------
3V3 or VIN (5V)       ----->  VCC
GND                   ----->  GND
GPIO 16 (UART2 RX)    ----->  TX
GPIO 17 (UART2 TX)    ----->  RX (Optional)

Status LEDs:
GPIO 2 (Built-in)     ----->  Blue LED (GPS Lock Active)
GPIO 4                ----->  Green LED (HTTPS Telemetry OK)
GPIO 5                ----->  Red LED (Error / No Network)
```

> **Note on Antenna Placement**: Place the active GPS ceramic patch antenna facing unobstructed sky near the shuttle windshield.

---

## 3. Firmware Flashing Instructions

1. Install [Arduino IDE](https://www.arduino.cc/en/software) or the **PlatformIO** extension in VS Code.
2. Add ESP32 board support via the Arduino Board Manager:
   - URL: `https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json`
3. Install required libraries from Library Manager:
   - **TinyGPS++** by Mikal Hart
   - **ArduinoJson** (v6 or v7) by Benoît Blanchon
4. Open [esp32_gps_tracker.ino](esp32_gps_tracker.ino).
5. Copy gps_tracker_config.example.h to the ignored gps_tracker_config.h. Provision a unique GPS device through the admin registry and assign it to the intended bus. Set the private Wi-Fi settings, device token, device and bus IDs, trusted root CA in PEM format, and the approved NTP host. Configure an HTTPS telemetry URL whose DNS name matches the server certificate.
6. Select Board: **DOIT ESP32 DEVKIT V1**, Baud: **115200**, and click **Upload**. Keep the private header and compiled firmware containing credentials out of version control and shared artifacts.

The tracker waits for a synchronized UTC clock before sending. It fails closed on missing credentials, HTTP URLs, and invalid server certificates. Deploy the appropriate trust anchor before a certificate authority change. Provision credentials with device flash protection where available.
---

## 4. Telemetry Payload Format

The device transmits authenticated telemetry via HTTPS POST:

```http
POST /api/v1/telemetry/location HTTP/1.1
Host: tracker.example.test
Content-Type: application/json
X-Device-Token: <one-time-provisioned-device-token>
X-Device-Id: ESP32-GPS-UNIT-01

{
  "busId": "bus-cc-01",
  "deviceId": "ESP32-GPS-UNIT-01",
  "latitude": 12.9716,
  "longitude": 77.5946,
  "speed": 28.4,
  "heading": 85.0,
  "accuracy": 4.5,
  "source": "esp32",
  "timestamp": 1797292800000
}
```

The backend ingests this event into Firebase Realtime Database. Student and admin apps read projected fleet positions through the authenticated API. Automatic approaching-bus notifications remain pending.
