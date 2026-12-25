import 'package:equatable/equatable.dart';

class LiveLocationModel extends Equatable {
  final String? busId;
  final String? routeId;
  final double latitude;
  final double longitude;
  final double? speed; // in km/h
  final double? heading;
  final double? accuracy;
  final String source; // 'simulator' | 'gps_device' | 'phone_gps' | 'esp32'
  final DateTime timestamp;
  final bool isStale;

  const LiveLocationModel({
    this.busId,
    this.routeId,
    required this.latitude,
    required this.longitude,
    this.speed,
    this.heading,
    this.accuracy,
    this.source = 'unknown',
    required this.timestamp,
    this.isStale = false,
  });

  bool get isSimulated => source.toLowerCase() == 'simulator';

  factory LiveLocationModel.fromJson(Map<dynamic, dynamic> json,
      {String? defaultBusId}) {
    final lat = (json['latitude'] as num?)?.toDouble();
    final lng = (json['longitude'] as num?)?.toDouble();
    if (lat == null ||
        lng == null ||
        !lat.isFinite ||
        !lng.isFinite ||
        lat.abs() > 90 ||
        lng.abs() > 180) {
      throw const FormatException('Invalid bus location');
    }
    final spd = (json['speed'] as num?)?.toDouble();
    final hdg = (json['heading'] as num?)?.toDouble();
    final acc = (json['accuracy'] as num?)?.toDouble();
    final src = json['source'] as String? ?? 'unknown';
    final id = json['busId'] as String? ?? defaultBusId;

    DateTime ts;
    final rawTs = json['timestamp'];
    if (rawTs is int) {
      ts = DateTime.fromMillisecondsSinceEpoch(rawTs);
    } else if (rawTs is String) {
      ts = DateTime.parse(rawTs);
    } else {
      throw const FormatException('Missing bus location timestamp');
    }

    final stale = json['isStale'] as bool? ?? true;

    return LiveLocationModel(
      busId: id,
      routeId: json['routeId'] as String?,
      latitude: lat,
      longitude: lng,
      speed: spd,
      heading: hdg,
      accuracy: acc,
      source: src,
      timestamp: ts,
      isStale: stale,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      if (busId != null) 'busId': busId,
      if (routeId != null) 'routeId': routeId,
      'latitude': latitude,
      'longitude': longitude,
      'speed': speed,
      'heading': heading,
      'accuracy': accuracy,
      'source': source,
      'timestamp': timestamp.toIso8601String(),
      'isStale': isStale,
    };
  }

  LiveLocationModel copyWith({
    String? busId,
    String? routeId,
    double? latitude,
    double? longitude,
    double? speed,
    double? heading,
    double? accuracy,
    String? source,
    DateTime? timestamp,
    bool? isStale,
  }) {
    return LiveLocationModel(
      busId: busId ?? this.busId,
      routeId: routeId ?? this.routeId,
      latitude: latitude ?? this.latitude,
      longitude: longitude ?? this.longitude,
      speed: speed ?? this.speed,
      heading: heading ?? this.heading,
      accuracy: accuracy ?? this.accuracy,
      source: source ?? this.source,
      timestamp: timestamp ?? this.timestamp,
      isStale: isStale ?? this.isStale,
    );
  }

  @override
  List<Object?> get props => [
        busId,
        routeId,
        latitude,
        longitude,
        speed,
        heading,
        accuracy,
        source,
        timestamp,
        isStale,
      ];
}
