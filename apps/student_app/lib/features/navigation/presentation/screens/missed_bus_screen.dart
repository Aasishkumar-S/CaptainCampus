import '../../../../staging.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/router/student_navigation.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../buses/presentation/providers/bus_providers.dart';
import '../../../routes/data/transit_catalog.dart';
import '../providers/missed_bus_providers.dart';
import 'walking_directions_screen.dart';

class MissedBusScreen extends ConsumerStatefulWidget {
  const MissedBusScreen({super.key});
  @override
  ConsumerState<MissedBusScreen> createState() => _MissedBusScreenState();
}

class _MissedBusScreenState extends ConsumerState<MissedBusScreen> {
  String? _stopId, _routeId;
  bool _edited = false, _locating = false;
  Position? _position;
  String? _locationMessage;
  MissedBusQueryArgs? _query;

  @override
  void initState() {
    super.initState();
    unawaited(_restore());
  }

  Future<void> _restore() async {
    final owner = ref.read(authStateProvider).value?.uid;
    if (owner == null) return;
    final draft = await ref
        .read(studentNavigationProvider)
        .restoreTripDraft(owner, ref.read(restoreDetailValidatorProvider));
    if (!mounted ||
        _edited ||
        ref.read(authStateProvider).value?.uid != owner) {
      return;
    }
    final preferred = ref.read(userProfileProvider).value?.preferredStopId;
    setState(() {
      _stopId = draft.stopId ?? preferred;
      _routeId = draft.routeId;
    });
  }

  void _save() {
    _edited = true;
    final owner = ref.read(authStateProvider).value?.uid;
    if (owner != null && _stopId != null) {
      unawaited(ref
          .read(studentNavigationProvider)
          .saveTripDraft(owner, stopId: _stopId!, routeId: _routeId));
    }
  }

  Future<void> _useLocation() async {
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
        if (mounted) {
          setState(() => _locationMessage = 'Device location is disabled.');
        }
        return;
      }
      var access = await Geolocator.checkPermission();
      if (access == LocationPermission.denied) {
        access = await Geolocator.requestPermission();
      }
      if (access != LocationPermission.always &&
          access != LocationPermission.whileInUse) {
        if (mounted) {
          setState(() => _locationMessage =
              'Location permission denied. You can still check your boarding stop.');
        }
        return;
      }
      final current = await Geolocator.getCurrentPosition(
          desiredAccuracy: LocationAccuracy.high,
          timeLimit: const Duration(seconds: 8));
      if (mounted) {
        setState(() {
          _position = current;
          _query = null;
          _locationMessage = 'Current location ready.';
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() => _locationMessage = 'Current location unavailable.');
      }
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  void _guide(String stopId) => context.push('/walking-directions',
      extra: BoardingGuidance(
        stopId: stopId,
        latitude: _position?.latitude,
        longitude: _position?.longitude,
      ));

  @override
  Widget build(BuildContext context) {
    final eligible = ref.watch(boardingStopsProvider);
    final catalog = ref.watch(activeStopsProvider);
    final settings = ref.watch(transitSettingsProvider);
    final valid = eligible.asData?.value ?? <String>{};
    final stops = (catalog.asData?.value ?? [])
        .where((stop) => valid.contains(stop.stopId))
        .toList();
    final current = _stopId ??
        (!_edited
            ? ref.watch(userProfileProvider).value?.preferredStopId
            : null);
    final selected =
        stops.any((stop) => stop.stopId == current) ? current : null;
    final routes = selected == null
        ? null
        : ref.watch(routesServingStopProvider(selected));
    final options = (routes?.asData?.value ?? [])
        .where((route) => route.stops
            .any((entry) => entry.stopId == selected && entry.isPickup))
        .toList();
    final intended =
        options.any((route) => route.routeId == _routeId) ? _routeId : null;
    final query = _query;
    return Scaffold(
      appBar: AppBar(title: const Text('Missed Bus Assistant')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        const Text('Check for another shuttle from an eligible boarding stop.'),
        const SizedBox(height: 12),
        if (catalog.isLoading || eligible.isLoading || settings.isLoading)
          const LinearProgressIndicator(),
        if ((eligible.error ?? catalog.error ?? settings.error)
            case final error?)
          TransitFailure(error, () {
            ref.invalidate(boardingStopsProvider);
            ref.invalidate(activeStopsProvider);
            ref.invalidate(transitSettingsProvider);
          }),
        if (settings.asData?.value case final limits?)
          Text(
              'Walking radius: ${limits.walkingMeters} m · Waiting window: ${limits.waitingMinutes} min'),
        if (eligible.hasValue && catalog.hasValue && stops.isEmpty)
          const Text('No eligible boarding stops are available.'),
        DropdownButtonFormField<String>(
          key: ValueKey(selected),
          initialValue: selected,
          isExpanded: true,
          decoration: const InputDecoration(labelText: 'Boarding stop'),
          items: [
            for (final stop in stops)
              DropdownMenuItem(
                  value: stop.stopId,
                  child: Text(stop.stopName, overflow: TextOverflow.ellipsis))
          ],
          onChanged: stops.isEmpty
              ? null
              : (value) {
                  setState(() {
                    _stopId = value;
                    _routeId = null;
                    _query = null;
                  });
                  _save();
                },
        ),
        const SizedBox(height: 12),
        if (routes?.isLoading == true) const LinearProgressIndicator(),
        if (routes?.error case final error?)
          TransitFailure(error,
              () => ref.invalidate(routesServingStopProvider(selected!))),
        DropdownButtonFormField<String>(
          key: ValueKey('route-$intended'),
          initialValue: intended ?? '',
          isExpanded: true,
          decoration:
              const InputDecoration(labelText: 'Intended route (optional)'),
          items: [
            const DropdownMenuItem(
                value: '', child: Text('Any eligible route')),
            for (final route in options)
              DropdownMenuItem(
                  value: route.routeId,
                  child: Text('${route.routeNumber} · ${route.routeName}',
                      overflow: TextOverflow.ellipsis)),
          ],
          onChanged: selected == null
              ? null
              : (value) {
                  setState(() {
                    _stopId = selected;
                    _routeId = value == '' ? null : value;
                    _query = null;
                  });
                  _save();
                },
        ),
        const SizedBox(height: 12),
        OutlinedButton(
            onPressed: _locating ? null : _useLocation,
            child: Text(_locating ? 'Locating…' : 'Use my location')),
        const Text(
            'If enabled, your current location is sent to the campus backend to identify nearby stops.'),
        if (_locationMessage != null) Text(_locationMessage!),
        const SizedBox(height: 12),
        FilledButton(
          onPressed: selected == null ||
                  settings.asData?.value.campus == null ||
                  routes?.hasError == true
              ? null
              : () {
                  final args = MissedBusQueryArgs(
                      preferredStopId: selected,
                      preferredRouteId: intended,
                      studentLatitude: _position?.latitude,
                      studentLongitude: _position?.longitude);
                  ref.invalidate(missedBusRecommendationsProvider(args));
                  setState(() => _query = args);
                },
          child: const Text('Check shuttles'),
        ),
        if (query != null)
          ref.watch(missedBusRecommendationsProvider(query)).when(
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (error, _) => TransitFailure(
                    error,
                    () => ref
                        .invalidate(missedBusRecommendationsProvider(query))),
                data: (response) => Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (response.recommendations.isEmpty)
                        const Text(
                            'No shuttle with a reliable arrival estimate was found at this stop.'),
                      for (final item in response.recommendations)
                        Card(
                            child: Padding(
                                padding: const EdgeInsets.all(12),
                                child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.stretch,
                                    children: [
                                      Text(
                                          '${item.busNumber} · ${item.routeCode} · ${item.routeName}'),
                                      Text(
                                          '${item.departureStopName} · Estimated arrival: ${item.etaMinutes} min'),
                                      if (item.simulated)
                                        const Text('Simulated telemetry'),
                                      Text(item.advice),
                                      TextButton(
                                          onPressed: () => context
                                              .go(busTrackingPath(item.busId)),
                                          child: const Text(
                                              'View Shuttle on Live Map')),
                                      TextButton(
                                          onPressed: () =>
                                              _guide(item.departureStopId),
                                          child:
                                              const Text('Boarding Guidance')),
                                    ]))),
                      if (response.nearbyStops.isNotEmpty) ...[
                        const Text(
                            'Nearby pickup stops · Walking reachability is unverified'),
                        for (final stop in response.nearbyStops)
                          ListTile(
                              title: Text(stop.name),
                              subtitle: Text(
                                  '${stop.distanceMeters} m straight-line'),
                              onTap: () => _guide(stop.stopId)),
                      ],
                    ]),
              ),
      ]),
    );
  }
}

String busTrackingPath(String busId) =>
    Uri(path: '/home/live-map', queryParameters: {'bus': busId}).toString();
