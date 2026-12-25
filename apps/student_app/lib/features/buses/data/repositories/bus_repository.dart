import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/network/api_client.dart';
import '../../../../core/network/transit_contract.dart';
import '../models/bus_model.dart';
import '../models/live_location_model.dart';
import 'live_fleet_subscription.dart';

final busRepositoryProvider = Provider<BusRepository>(
    (ref) => BusRepository(apiClient: ref.watch(apiClientProvider)));

class BusRepository {
  BusRepository({required ApiClient apiClient}) : _api = apiClient;
  final ApiClient _api;

  Future<List<BusModel>> getBuses() async => transitList(
      transitData(await _api
          .get('/buses', queryParameters: {'includeLocations': 'false'})),
      BusModel.fromJson);

  Future<BusModel> getBusById(String id) async =>
      BusModel.fromJson(transitObject(
          transitData(await _api.get('/buses/${Uri.encodeComponent(id)}'))));

  Stream<Map<String, LiveLocationModel>> getLiveLocationsStream() =>
      watchFleetLocations(_api);
}
