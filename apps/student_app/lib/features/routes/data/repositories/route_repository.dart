import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/network/api_client.dart';
import '../../../../core/network/transit_contract.dart';
import '../models/route_model.dart';

final routeRepositoryProvider = Provider<RouteRepository>(
    (ref) => RouteRepository(apiClient: ref.watch(apiClientProvider)));

class RouteRepository {
  RouteRepository({required ApiClient apiClient}) : _api = apiClient;
  final ApiClient _api;

  Future<List<RouteSummaryModel>> getRoutes() async => transitList(
      transitData(await _api.get('/routes')), RouteSummaryModel.fromJson);

  Future<RouteModel> getRouteById(String id) async =>
      RouteModel.fromJson(transitObject(
          transitData(await _api.get('/routes/${Uri.encodeComponent(id)}'))));
}
