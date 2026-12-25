import '../../../../staging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/constants/app_constants.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../buses/data/models/live_location_model.dart';
import '../../../buses/presentation/providers/bus_providers.dart';
import '../../../routes/data/models/route_model.dart';
import '../../../routes/data/transit_catalog.dart';
import '../../../stops/data/models/stop_model.dart';

class LiveMapScreen extends ConsumerStatefulWidget {
  const LiveMapScreen({super.key, this.busId, this.routeId});
  final String? busId, routeId;

  @override
  ConsumerState<LiveMapScreen> createState() => _LiveMapScreenState();
}

class _LiveMapScreenState extends ConsumerState<LiveMapScreen> {
  final _map = MapController();
  LatLng? _studentPosition;
  bool _mapReady = false;
  bool _locating = false;
  String? _focused;
  String? _focusedRoute;

  Future<void> _locate() async {
    if (staging) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('Student GPS is disabled in staging.')),
      );
      return;
    }
    if (_locating) return;
    setState(() => _locating = true);
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        throw const _LocationIssue('Turn on device location to recenter.');
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission != LocationPermission.always &&
          permission != LocationPermission.whileInUse) {
        throw const _LocationIssue(
            'Location permission is required to show your position.');
      }
      final location = await Geolocator.getCurrentPosition(
        desiredAccuracy: LocationAccuracy.high,
        timeLimit: const Duration(seconds: 8),
      );
      if (!mounted) return;
      final point = LatLng(location.latitude, location.longitude);
      setState(() => _studentPosition = point);
      if (_mapReady) _map.move(point, 15);
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(error is _LocationIssue
            ? error.message
            : 'Current location is unavailable.'),
      ));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  void _focus(String? busId, LiveLocationModel? location) {
    if (!_mapReady || busId == null || location == null || _focused == busId) {
      return;
    }
    _focused = busId;
    _map.move(LatLng(location.latitude, location.longitude), 15);
  }

  void _focusRoute(String? routeId, List<LatLng> geometry) {
    if (!_mapReady ||
        routeId == null ||
        _focusedRoute == routeId ||
        geometry.isEmpty) {
      return;
    }
    _focusedRoute = routeId;
    _map.move(geometry.first, 14);
  }

  @override
  void didUpdateWidget(covariant LiveMapScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.busId != widget.busId ||
        oldWidget.routeId != widget.routeId) {
      _focused = null;
      _focusedRoute = null;
    }
  }

  @override
  void dispose() {
    _map.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final busId = widget.busId;
    final catalog = ref.watch(busesListProvider);
    final stops = ref.watch(activeStopsProvider);
    final positions = ref.watch(liveLocationsStreamProvider);
    final settings = ref.watch(transitSettingsProvider);
    final locationMap =
        positions.asData?.value ?? const <String, LiveLocationModel>{};
    final focus = locationMap[busId];
    final routeId = widget.routeId ?? focus?.routeId;
    final fleet = catalog.asData?.value ?? [];
    final knownStops = stops.asData?.value ?? [];
    final registeredFocus = fleet.any((bus) => bus.busId == busId);
    final campus = settings.asData?.value.campus;
    final campusPoint =
        campus == null ? null : LatLng(campus.latitude, campus.longitude);
    final activeRoute =
        routeId == null ? null : ref.watch(routeDetailsProvider(routeId));
    final route = activeRoute?.asData?.value;
    final geometry =
        route == null ? <LatLng>[] : routePoints(route, knownStops);
    final groups = <String, List<_MapItem>>{};
    void add(_MapItem item) {
      final cell =
          '${(item.point.latitude * 2000).round()}:${(item.point.longitude * 2000).round()}';
      groups.putIfAbsent(cell, () => []).add(item);
    }

    for (final stop in knownStops
        .where((stop) => usablePoint(stop.latitude, stop.longitude))) {
      if (route != null &&
          !route.stops.any((entry) => entry.stopId == stop.stopId)) {
        continue;
      }
      add(_MapItem(
          LatLng(stop.latitude, stop.longitude),
          stop.stopName,
          Icons.pin_drop,
          AppColors.success,
          () => context.push('/stop/${Uri.encodeComponent(stop.stopId)}')));
    }
    for (final bus in fleet) {
      final position = locationMap[bus.busId];
      if (position == null ||
          (routeId != null &&
              position.routeId != routeId &&
              bus.busId != busId)) {
        continue;
      }
      final status = position.isStale ? 'Stale GPS' : 'Fresh GPS';
      add(_MapItem(
          LatLng(position.latitude, position.longitude),
          '${bus.busNumber} · ${position.isSimulated ? 'Simulated · ' : ''}$status',
          Icons.directions_bus,
          position.isStale ? AppColors.textSecondary : AppColors.primary,
          () => context.push('/bus/${Uri.encodeComponent(bus.busId)}')));
    }

    LatLng? firstStop;
    for (final stop in knownStops) {
      if (usablePoint(stop.latitude, stop.longitude)) {
        firstStop = LatLng(stop.latitude, stop.longitude);
        break;
      }
    }
    final selectedPoint = registeredFocus && focus != null
        ? LatLng(focus.latitude, focus.longitude)
        : null;
    final center = campusPoint ??
        _studentPosition ??
        firstStop ??
        selectedPoint ??
        geometry.firstOrNull;
    final campusStatus =
        campus == null ? 'College map centre is not configured.' : campus.name;
    final selectedName =
        fleet.where((bus) => bus.busId == busId).firstOrNull?.busNumber;
    final showSimulation = fleet.any((bus) =>
        locationMap[bus.busId]?.isSimulated == true &&
        (routeId == null ||
            locationMap[bus.busId]?.routeId == routeId ||
            bus.busId == busId));
    if (registeredFocus && focus != null && _focused != busId) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _focus(busId, focus);
      });
    } else if (busId == null &&
        routeId != _focusedRoute &&
        geometry.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _focusRoute(routeId, geometry);
      });
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Live Map'), actions: [
        IconButton(
            tooltip: 'Browse routes',
            icon: const Icon(Icons.alt_route),
            onPressed: () => context.push('/routes')),
        IconButton(
            tooltip: 'Recenter to college',
            icon: const Icon(Icons.school_outlined),
            onPressed: campusPoint == null
                ? null
                : () {
                    if (_mapReady) _map.move(campusPoint, 14);
                  }),
        IconButton(
            tooltip: 'My location',
            icon: const Icon(Icons.my_location),
            onPressed: _locating ? null : _locate),
      ]),
      body: Column(children: [
        if (settings.isLoading ||
            stops.isLoading ||
            catalog.isLoading ||
            positions.isLoading)
          const LinearProgressIndicator(),
        if (catalog.hasError ||
            stops.hasError ||
            positions.hasError ||
            settings.hasError)
          Padding(
              padding: const EdgeInsets.all(8),
              child: TransitFailure(
                (catalog.error ??
                    stops.error ??
                    positions.error ??
                    settings.error)!,
                () {
                  ref.invalidate(busesListProvider);
                  ref.invalidate(activeStopsProvider);
                  ref.invalidate(liveLocationsStreamProvider);
                  ref.invalidate(transitSettingsProvider);
                },
              )),
        if (activeRoute?.error case final error?)
          TransitFailure(
              error, () => ref.invalidate(routeDetailsProvider(routeId!))),
        if (activeRoute?.isLoading == true)
          const Text('Loading route geometry…'),
        if (center != null)
          Padding(padding: const EdgeInsets.all(6), child: Text(campusStatus)),
        if (busId != null)
          Padding(
              padding: const EdgeInsets.all(8),
              child: Text(
                '${selectedName ?? 'Selected bus'}: ${!registeredFocus || focus == null ? 'location unavailable' : '${focus.isStale ? 'stale GPS' : 'fresh GPS'} · ${localTransitTime(focus.timestamp)}'}',
                textAlign: TextAlign.center,
              )),
        if (showSimulation) const Text('Simulated telemetry'),
        if (geometry.length > 1)
          Text(route!.geometry.isEmpty
              ? 'Approximate line connecting ordered stops'
              : 'Recorded route geometry'),
        Expanded(
          child: center == null
              ? Center(
                  child: Text(settings.isLoading
                      ? 'Loading map…'
                      : 'No configured centre or stop location is available.'))
              : FlutterMap(
                  mapController: _map,
                  options: MapOptions(
                      initialCenter: center,
                      initialZoom: 14,
                      onMapReady: () {
                        _mapReady = true;
                        if (registeredFocus) _focus(busId, focus);
                        if (busId == null) _focusRoute(routeId, geometry);
                      }),
                  children: [
                    if (!staging && !AppConstants.useLocalEmulators)
                      TileLayer(
                        urlTemplate:
                            'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                        userAgentPackageName: 'com.captaincampus.student',
                        panBuffer: 0,
                      ),
                    if (geometry.length > 1)
                      PolylineLayer(polylines: [
                        Polyline(
                            points: geometry,
                            color: AppColors.primary,
                            strokeWidth: 4),
                      ]),
                    MarkerLayer(markers: [
                      for (final cluster in groups.values)
                        Marker(
                            point: cluster.first.point,
                            width: 46,
                            height: 46,
                            child: IconButton.filled(
                              tooltip: cluster.length == 1
                                  ? cluster.first.label
                                  : '${cluster.length} nearby markers',
                              style: IconButton.styleFrom(
                                backgroundColor: cluster.length == 1
                                    ? cluster.first.color
                                    : AppColors.primaryDark,
                                foregroundColor: Colors.white,
                              ),
                              onPressed: () {
                                if (cluster.length == 1) {
                                  cluster.first.open();
                                  return;
                                }
                                showModalBottomSheet<void>(
                                    context: context,
                                    builder: (dialog) => SafeArea(
                                          child: ListView(
                                              shrinkWrap: true,
                                              children: [
                                                for (final item in cluster)
                                                  ListTile(
                                                      leading: Icon(item.icon),
                                                      title: Text(item.label),
                                                      onTap: () {
                                                        Navigator.pop(dialog);
                                                        item.open();
                                                      }),
                                              ]),
                                        ));
                              },
                              icon: cluster.length == 1
                                  ? Icon(cluster.first.icon)
                                  : Text('${cluster.length}'),
                            )),
                      if (_studentPosition case final point?)
                        Marker(
                            point: point,
                            child: const Icon(Icons.my_location,
                                color: AppColors.primaryDark)),
                    ]),
                    if (!AppConstants.useLocalEmulators)
                      SimpleAttributionWidget(
                        source: const Text('© OpenStreetMap contributors'),
                        onTap: () async {
                          await launchUrl(
                              Uri.https('www.openstreetmap.org', '/copyright'),
                              mode: LaunchMode.externalApplication);
                        },
                      ),
                  ],
                ),
        ),
      ]),
    );
  }
}

bool usablePoint(double latitude, double longitude) =>
    latitude.isFinite &&
    longitude.isFinite &&
    latitude.abs() <= 90 &&
    longitude.abs() <= 180;

List<LatLng> routePoints(RouteModel route, List<StopModel> stops) {
  if (route.geometry.length > 1) {
    return route.geometry.map((point) => LatLng(point.lat, point.lng)).toList();
  }
  final byId = {for (final stop in stops) stop.stopId: stop};
  final points = <LatLng>[];
  final sequence = [...route.stops]
    ..sort((a, b) => a.sequence.compareTo(b.sequence));
  for (final entry in sequence) {
    final stop = byId[entry.stopId];
    if (stop == null || !usablePoint(stop.latitude, stop.longitude)) return [];
    points.add(LatLng(stop.latitude, stop.longitude));
  }
  return points;
}

class _MapItem {
  const _MapItem(this.point, this.label, this.icon, this.color, this.open);
  final LatLng point;
  final String label;
  final IconData icon;
  final Color color;
  final VoidCallback open;
}

class _LocationIssue implements Exception {
  const _LocationIssue(this.message);
  final String message;
}
