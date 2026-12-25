import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/network/api_client.dart';
import '../../../../core/network/transit_contract.dart';
import '../models/missed_bus_model.dart';

final missedBusRepositoryProvider = Provider<MissedBusRepository>(
    (ref) => MissedBusRepository(apiClient: ref.watch(apiClientProvider)));

class MissedBusRepository {
  MissedBusRepository({required ApiClient apiClient}) : _api = apiClient;
  final ApiClient _api;

  Future<MissedBusResponseModel> getRecommendations({
    required String preferredStopId,
    String? preferredRouteId,
    String? destinationStopId,
    double? studentLatitude,
    double? studentLongitude,
  }) async {
    final result = await _api.post('/missed-bus', body: {
      'preferredStopId': preferredStopId,
      if (preferredRouteId != null) 'preferredRouteId': preferredRouteId,
      if (destinationStopId != null) 'destinationStopId': destinationStopId,
      if (studentLatitude != null && studentLongitude != null) ...{
        'studentLatitude': studentLatitude,
        'studentLongitude': studentLongitude,
      },
    });
    return MissedBusResponseModel.fromJson(transitObject(transitData(result)));
  }
}
