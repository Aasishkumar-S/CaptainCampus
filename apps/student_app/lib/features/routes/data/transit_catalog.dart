import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/transit_contract.dart';
import '../../auth/presentation/providers/auth_provider.dart';

class CampusLocation {
  const CampusLocation(this.stopId, this.name, this.latitude, this.longitude);
  final String stopId, name;
  final double latitude, longitude;
  factory CampusLocation.fromJson(Map<String, dynamic> json) => CampusLocation(
        json['stopId'] as String,
        json['name'] as String,
        (json['latitude'] as num).toDouble(),
        (json['longitude'] as num).toDouble(),
      );
}

class TransitSettings {
  const TransitSettings(
      this.walkingMeters, this.waitingMinutes, this.staleSeconds, this.campus);
  final int walkingMeters, waitingMinutes, staleSeconds;
  final CampusLocation? campus;
  factory TransitSettings.fromJson(Map<String, dynamic> json) =>
      TransitSettings(
        json['maxWalkingDistanceMeters'] as int,
        json['maxWaitingMinutes'] as int,
        json['staleGpsThresholdSeconds'] as int,
        json['campus'] == null
            ? null
            : CampusLocation.fromJson(transitObject(json['campus'])),
      );
}

class StudentTrip {
  const StudentTrip(
      this.id, this.busId, this.routeId, this.status, this.scheduledStart);
  final String id, busId, routeId, status;
  final DateTime? scheduledStart;
  factory StudentTrip.fromJson(Map<String, dynamic> json) => StudentTrip(
        json['tripId'] as String,
        json['busId'] as String,
        json['routeId'] as String,
        json['status'] as String,
        DateTime.tryParse(json['scheduledStart'] as String? ?? ''),
      );
  String get label => switch (status) {
        'in_progress' => 'In progress',
        'scheduled' => 'Scheduled',
        'completed' => 'Completed',
        'delayed' => 'Delayed',
        _ => 'Unavailable',
      };
}

final transitSettingsProvider = FutureProvider<TransitSettings>((ref) async {
  ref.watch(authStateProvider.select((state) => state.value?.uid));
  return TransitSettings.fromJson(transitObject(transitData(
    await ref.watch(apiClientProvider).get('/settings/public'),
  )));
});

final boardingStopsProvider = FutureProvider<Set<String>>((ref) async {
  ref.watch(authStateProvider.select((state) => state.value?.uid));
  final data =
      transitData(await ref.watch(apiClientProvider).get('/boarding-stops'));
  if (data is! List) throw const FormatException('Expected boarding stop IDs');
  return data.cast<String>().toSet();
});

final studentTripsProvider = FutureProvider.autoDispose
    .family<List<StudentTrip>, String?>((ref, routeId) async {
  ref.watch(authStateProvider.select((state) => state.value?.uid));
  final refresh = Timer(const Duration(seconds: 20), ref.invalidateSelf);
  ref.onDispose(refresh.cancel);
  final api = ref.watch(apiClientProvider);
  return transitList(
      transitData(await api.get(
        '/transit/trips',
        queryParameters: routeId == null ? null : {'routeId': routeId},
      )),
      StudentTrip.fromJson);
});

final preferredBoardingProvider =
    Provider<Future<void> Function(String?)>((ref) {
  return (id) async {
    final uid = ref.read(authStateProvider).value?.uid;
    if (uid == null) throw StateError('Student session required');
    final data =
        transitObject(transitData(await ref.read(apiClientProvider).patch(
      '/me/preferred-stop',
      body: {'preferredStopId': id},
    )));
    if (data['preferredStopId'] != id) {
      throw const FormatException('Preference was not confirmed');
    }
    if (ref.read(authStateProvider).value?.uid == uid) {
      ref.invalidate(userProfileProvider);
    }
  };
});
