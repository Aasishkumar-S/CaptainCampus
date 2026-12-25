import 'package:equatable/equatable.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../data/models/bus_model.dart';
import '../../data/models/live_location_model.dart';
import '../../data/repositories/bus_repository.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../routes/data/models/route_model.dart';
import '../../../routes/data/repositories/route_repository.dart';
import '../../../stops/data/models/stop_model.dart';
import '../../../stops/data/models/eta_model.dart';
import '../../../stops/data/repositories/stop_repository.dart';

final busesListProvider = FutureProvider<List<BusModel>>(
    (ref) => ref.watch(busRepositoryProvider).getBuses());

final busDetailsProvider = FutureProvider.autoDispose.family<BusModel, String>(
    (ref, id) => ref.watch(busRepositoryProvider).getBusById(id));

final liveLocationsStreamProvider =
    StreamProvider.autoDispose<Map<String, LiveLocationModel>>((ref) {
  final uid = ref.watch(authStateProvider.select((state) => state.value?.uid));
  if (uid == null) return Stream.value({});
  return ref.watch(busRepositoryProvider).getLiveLocationsStream();
});

final selectedStopProvider = StateProvider<StopModel?>((ref) => null);

final activeRoutesProvider = FutureProvider<List<RouteSummaryModel>>(
    (ref) => ref.watch(routeRepositoryProvider).getRoutes());

final routeDetailsProvider = FutureProvider.autoDispose
    .family<RouteModel, String>(
        (ref, id) => ref.watch(routeRepositoryProvider).getRouteById(id));

final routesServingStopProvider = FutureProvider.autoDispose
    .family<List<RouteModel>, String>((ref, stopId) async {
  final repository = ref.watch(routeRepositoryProvider);
  final summaries = await ref.watch(activeRoutesProvider.future);
  final details = await Future.wait(
      summaries.map((route) => repository.getRouteById(route.routeId)));
  return details
      .where((route) => route.stops.any((stop) => stop.stopId == stopId))
      .toList();
});

final activeStopsProvider = FutureProvider<List<StopModel>>(
    (ref) => ref.watch(stopRepositoryProvider).getStops());

final stopDetailsProvider = FutureProvider.autoDispose
    .family<StopModel, String>(
        (ref, id) => ref.watch(stopRepositoryProvider).getStopById(id));

class EtaQueryParams extends Equatable {
  const EtaQueryParams({required this.stopId, required this.routeId});
  final String stopId, routeId;
  @override
  List<Object?> get props => [stopId, routeId];
}

final etaProvider = FutureProvider.autoDispose
    .family<List<EtaModel>, EtaQueryParams>((ref, params) => ref
        .watch(stopRepositoryProvider)
        .getEtasForStop(stopId: params.stopId, routeId: params.routeId));

class FavoriteStopsNotifier extends StateNotifier<AsyncValue<List<String>>> {
  FavoriteStopsNotifier(this._repository, this._uid)
      : super(const AsyncValue.loading()) {
    _load();
  }
  final StopRepository _repository;
  final String? _uid;
  bool _saving = false;

  Future<void> _load() async {
    final result = await AsyncValue.guard<List<String>>(() async =>
        _uid == null ? <String>[] : await _repository.getFavoriteStopIds(_uid));
    if (mounted) state = result;
  }

  Future<void> toggleFavorite(String stopId) async {
    final uid = _uid;
    if (uid == null || _saving || state.isLoading) return;
    _saving = true;
    try {
      final ids = await _repository.toggleFavoriteStop(uid, stopId);
      if (mounted) state = AsyncValue.data(ids);
    } finally {
      _saving = false;
    }
  }
}

final favoriteStopsProvider =
    StateNotifierProvider<FavoriteStopsNotifier, AsyncValue<List<String>>>(
        (ref) {
  final uid = ref.watch(authStateProvider.select((state) => state.value?.uid));
  return FavoriteStopsNotifier(ref.watch(stopRepositoryProvider), uid);
});
