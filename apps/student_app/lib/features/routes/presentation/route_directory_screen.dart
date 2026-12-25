import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/widgets/common/transit_widgets.dart';
import '../../buses/presentation/providers/bus_providers.dart';
import '../data/transit_catalog.dart';

class RouteDirectoryScreen extends ConsumerStatefulWidget {
  const RouteDirectoryScreen({super.key});
  @override
  ConsumerState<RouteDirectoryScreen> createState() =>
      _RouteDirectoryScreenState();
}

class _RouteDirectoryScreenState extends ConsumerState<RouteDirectoryScreen> {
  String search = '';
  @override
  Widget build(BuildContext context) {
    final routes = ref.watch(activeRoutesProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('All Routes')),
      body: Column(children: [
        Padding(
            padding: const EdgeInsets.all(16),
            child: TextField(
              decoration: const InputDecoration(
                  labelText: 'Search route codes or names',
                  prefixIcon: Icon(Icons.search)),
              onChanged: (value) =>
                  setState(() => search = value.trim().toLowerCase()),
            )),
        Expanded(
            child: routes.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (error, _) => Center(
              child: TransitFailure(
                  error, () => ref.invalidate(activeRoutesProvider))),
          data: (items) {
            final matching = items
                .where((route) => '${route.routeNumber} ${route.routeName}'
                    .toLowerCase()
                    .contains(search))
                .toList();
            if (matching.isEmpty) {
              return Center(
                  child: Text(search.isEmpty
                      ? 'No active routes are available.'
                      : 'No routes match your search.'));
            }
            return ListView(children: [
              for (final route in matching)
                ListTile(
                    title: Text('${route.routeNumber} · ${route.routeName}'),
                    subtitle:
                        Text('${route.stopCount} stops · ${route.status}'),
                    onTap: () => context
                        .push('/routes/${Uri.encodeComponent(route.routeId)}')),
            ]);
          },
        )),
      ]),
    );
  }
}

class RouteDetailScreen extends ConsumerWidget {
  const RouteDetailScreen({super.key, required this.routeId});
  final String routeId;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final details = ref.watch(routeDetailsProvider(routeId));
    final stops = ref.watch(activeStopsProvider);
    final buses = ref.watch(busesListProvider);
    final trips = ref.watch(studentTripsProvider(routeId));
    return Scaffold(
        appBar: AppBar(title: const Text('Route Details')),
        body: details.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (error, _) => Center(
              child: TransitFailure(
                  error, () => ref.invalidate(routeDetailsProvider(routeId)))),
          data: (route) =>
              ListView(padding: const EdgeInsets.all(16), children: [
            Text('${route.routeNumber} · ${route.routeName}',
                style: Theme.of(context).textTheme.headlineSmall),
            Text(route.isActive
                ? 'Active · ${route.direction ?? 'Direction unavailable'}'
                : 'Route unavailable'),
            FilledButton(
                onPressed: () => context.go(Uri(
                    path: '/home/live-map',
                    queryParameters: {'route': routeId}).toString()),
                child: const Text('View route on map')),
            const Text('Stops in travel order'),
            stops.when(
              loading: () => const LinearProgressIndicator(),
              error: (error, _) => TransitFailure(
                  error, () => ref.invalidate(activeStopsProvider)),
              data: (catalog) {
                final byId = {for (final stop in catalog) stop.stopId: stop};
                if (route.stops.isEmpty) {
                  return const Text('No stop sequence is available.');
                }
                return Column(children: [
                  for (final entry in route.stops)
                    ListTile(
                      leading: Text('${entry.sequence}'),
                      title: Text(
                          byId[entry.stopId]?.stopName ?? 'Unavailable stop'),
                      subtitle: Text([
                        if (entry.isPickup) 'Pickup',
                        if (entry.isDropoff) 'Drop-off',
                        if (entry.scheduledOffset != null)
                          '+${entry.scheduledOffset} min from departure',
                      ].join(' · ')),
                      onTap: byId.containsKey(entry.stopId)
                          ? () => context.push(
                              '/stop/${Uri.encodeComponent(entry.stopId)}')
                          : null,
                    ),
                ]);
              },
            ),
            const Text('Assigned buses'),
            buses.when(
              loading: () => const LinearProgressIndicator(),
              error: (error, _) => TransitFailure(
                  error, () => ref.invalidate(busesListProvider)),
              data: (fleet) {
                final assigned =
                    fleet.where((bus) => bus.currentRouteId == routeId);
                return Text(assigned.isEmpty
                    ? 'No assigned buses are available.'
                    : assigned.map((bus) => bus.busNumber).join(', '));
              },
            ),
            const SizedBox(height: 12),
            const Text('Trips'),
            trips.when(
              loading: () => const LinearProgressIndicator(),
              error: (error, _) => TransitFailure(
                  error, () => ref.invalidate(studentTripsProvider(routeId))),
              data: (items) {
                if (items.isEmpty) {
                  return const Text(
                      'No current or upcoming trips are available.');
                }
                final names = {
                  for (final bus in buses.asData?.value ?? [])
                    bus.busId: bus.busNumber
                };
                final ordered = [...items]..sort((a, b) =>
                    (a.scheduledStart?.millisecondsSinceEpoch ?? 0).compareTo(
                        b.scheduledStart?.millisecondsSinceEpoch ?? 0));
                return Column(children: [
                  for (final trip in ordered)
                    ListTile(
                        title: Text(
                            '${trip.label} · ${names[trip.busId] ?? 'Bus unavailable'}'),
                        subtitle: Text(trip.scheduledStart == null
                            ? 'Schedule unavailable'
                            : localTransitTime(trip.scheduledStart!))),
                ]);
              },
            ),
          ]),
        ));
  }
}
