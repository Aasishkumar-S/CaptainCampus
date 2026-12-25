import 'package:equatable/equatable.dart';

class MissedBusRecommendationModel extends Equatable {
  final String busId;
  final String busNumber;
  final String routeId;
  final String routeCode;
  final String routeName;
  final String departureStopId;
  final String departureStopName;
  final int etaMinutes;
  final String advice;
  final bool simulated;

  const MissedBusRecommendationModel({
    required this.busId,
    required this.busNumber,
    required this.routeId,
    required this.routeCode,
    required this.routeName,
    required this.departureStopId,
    required this.departureStopName,
    required this.etaMinutes,
    required this.advice,
    this.simulated = false,
  });

  factory MissedBusRecommendationModel.fromJson(Map<String, dynamic> json) {
    return MissedBusRecommendationModel(
      busId: json['busId'] as String,
      busNumber: json['busNumber'] as String,
      routeId: json['routeId'] as String,
      routeCode: json['routeCode'] as String,
      routeName: json['routeName'] as String,
      departureStopId: json['departureStopId'] as String,
      departureStopName: json['departureStopName'] as String,
      etaMinutes: (json['etaMinutes'] as num).toInt(),
      advice: json['advice'] as String,
      simulated: json['simulated'] == true,
    );
  }

  @override
  List<Object?> get props => [
        busId,
        busNumber,
        routeId,
        routeCode,
        routeName,
        departureStopId,
        departureStopName,
        etaMinutes,
        advice,
        simulated,
      ];
}

class MissedBusResponseModel extends Equatable {
  final String originalStopId;
  final List<MissedBusRecommendationModel> recommendations;
  final List<({String stopId, String name, int distanceMeters})> nearbyStops;

  const MissedBusResponseModel({
    required this.originalStopId,
    this.recommendations = const [],
    this.nearbyStops = const [],
  });

  factory MissedBusResponseModel.fromJson(Map<String, dynamic> json) {
    final list = (json['recommendations'] as List<dynamic>?)
            ?.map((e) => MissedBusRecommendationModel.fromJson(
                e as Map<String, dynamic>))
            .toList() ??
        [];

    return MissedBusResponseModel(
      originalStopId: json['originalStopId'] as String,
      recommendations: list,
      nearbyStops: (json['nearbyStops'] as List?)
              ?.map((value) => (
                    stopId: value['stopId'] as String,
                    name: value['name'] as String,
                    distanceMeters: value['distanceMeters'] as int,
                  ))
              .toList() ??
          [],
    );
  }

  @override
  List<Object?> get props => [originalStopId, recommendations, nearbyStops];
}
