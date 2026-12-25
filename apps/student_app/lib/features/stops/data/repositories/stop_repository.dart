import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/network/api_client.dart';
import '../../../../core/network/transit_contract.dart';
import '../../../../core/services/local_storage_service.dart';
import '../models/eta_model.dart';
import '../models/stop_model.dart';

final stopRepositoryProvider = Provider<StopRepository>((ref) => StopRepository(
      apiClient: ref.watch(apiClientProvider),
      storageService: ref.watch(localStorageServiceProvider),
    ));

class StopRepository {
  StopRepository(
      {required ApiClient apiClient,
      required LocalStorageService storageService})
      : _api = apiClient,
        _storage = storageService;
  final ApiClient _api;
  final LocalStorageService _storage;

  Future<List<StopModel>> getStops() async =>
      transitList(transitData(await _api.get('/stops')), StopModel.fromJson);

  Future<StopModel> getStopById(String id) async =>
      StopModel.fromJson(transitObject(
          transitData(await _api.get('/stops/${Uri.encodeComponent(id)}'))));

  String _favoritesKey(String uid) =>
      'favorite_stop_ids.${Uri.encodeComponent(uid)}';

  Future<List<String>> getFavoriteStopIds(String uid) =>
      _storage.getStringList(_favoritesKey(uid));

  Future<List<String>> toggleFavoriteStop(String uid, String stopId) async {
    final ids = (await getFavoriteStopIds(uid)).toSet();
    if (!ids.remove(stopId)) ids.add(stopId);
    final result = ids.toList();
    if (!await _storage.saveStringList(_favoritesKey(uid), result)) {
      throw StateError('Could not save favorites');
    }
    return result;
  }

  Future<List<EtaModel>> getEtasForStop(
      {required String stopId, required String routeId}) async {
    final response = await _api
        .get('/eta', queryParameters: {'stopId': stopId, 'routeId': routeId});
    return transitList(transitData(response), EtaModel.fromJson);
  }
}
