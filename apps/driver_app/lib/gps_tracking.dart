import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import 'package:permission_handler/permission_handler.dart';

import 'driver_api.dart';

class GpsFix {
  const GpsFix(
    this.latitude,
    this.longitude,
    this.accuracy,
    this.timestamp, {
    this.speed,
    this.speedAccuracy,
  });
  factory GpsFix.fromEvent(Json data) => GpsFix(
    (data['latitude'] as num).toDouble(),
    (data['longitude'] as num).toDouble(),
    (data['accuracy'] as num).toDouble(),
    data['timestamp'] as int,
    speed: (data['speed'] as num?)?.toDouble(),
    speedAccuracy: (data['speedAccuracy'] as num?)?.toDouble(),
  );
  final double latitude, longitude, accuracy;
  final int timestamp;
  final double? speed, speedAccuracy;
  bool fresh(int now) =>
      latitude.isFinite &&
      latitude.abs() <= 90 &&
      longitude.isFinite &&
      longitude.abs() <= 180 &&
      accuracy.isFinite &&
      accuracy > 0 &&
      accuracy <= 100 &&
      timestamp >= now - 8000 &&
      timestamp <= now + 1000;
  Json get payload => {
    'latitude': latitude,
    'longitude': longitude,
    'accuracy': accuracy,
    'timestamp': timestamp,
    if (speed != null && speed!.isFinite && speed! >= 0 && speed! * 3.6 <= 200)
      'speed': speed! * 3.6,
  };
}

/// Compare against the last successfully sent fix, with an accuracy-aware deadband.
class AdaptiveGps {
  GpsFix? lastAccepted;
  int? lastAttemptAt;
  bool moving(GpsFix fix) {
    final previous = lastAccepted;
    final confirmedSpeed =
        fix.speed != null &&
        fix.speedAccuracy != null &&
        fix.speed! - fix.speedAccuracy! >= 1.0;
    if (confirmedSpeed || previous == null) return true;
    final distance = Geolocator.distanceBetween(
      previous.latitude,
      previous.longitude,
      fix.latitude,
      fix.longitude,
    );
    return distance >
        math.max(
          10,
          math.sqrt(
            previous.accuracy * previous.accuracy + fix.accuracy * fix.accuracy,
          ),
        );
  }

  bool shouldSend(GpsFix fix, int now) {
    if (!fix.fresh(now) ||
        (lastAccepted != null && fix.timestamp <= lastAccepted!.timestamp)) {
      return false;
    }
    final attempt = lastAttemptAt;
    if (attempt != null && now - attempt < 5000) return false;
    final last = lastAccepted;
    return last == null ||
        moving(fix) ||
        fix.timestamp - last.timestamp >= 30000;
  }
}

abstract interface class LocationPort {
  Stream<Json> get events;
  Future<bool> readiness();
  Future<void> start(int leaseMs, int generation);
  Future<bool> renew(int leaseMs, int generation);
  Future<void> stop();
}

class AndroidLocationPort implements LocationPort {
  static const methods = MethodChannel('captain.driver/location');
  static const channel = EventChannel('captain.driver/location-events');
  @override
  Stream<Json> get events => channel.receiveBroadcastStream().map(
    (event) => Map<String, dynamic>.from(event as Map),
  );
  @override
  Future<bool> readiness() async {
    final location = await Permission.locationWhenInUse.request();
    if (!location.isGranted || !await Geolocator.isLocationServiceEnabled()) {
      return false;
    }
    final accuracy = await Geolocator.getLocationAccuracy();
    if (accuracy != LocationAccuracyStatus.precise) return false;
    if (!(await Permission.notification.request()).isGranted) return false;
    return await methods.invokeMethod<bool>('ready') == true;
  }

  @override
  Future<void> start(int leaseMs, int generation) => methods.invokeMethod(
    'start',
    {'leaseMs': leaseMs, 'generation': generation},
  );
  @override
  Future<bool> renew(int leaseMs, int generation) async =>
      await methods.invokeMethod<bool>('renew', {
        'leaseMs': leaseMs,
        'generation': generation,
      }) ==
      true;
  @override
  Future<void> stop() => methods.invokeMethod('stop');
}
