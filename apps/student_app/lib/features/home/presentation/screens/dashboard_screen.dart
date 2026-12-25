import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../buses/presentation/providers/bus_providers.dart';
import '../../../routes/data/transit_catalog.dart';
import '../../../stops/presentation/screens/stop_detail_screen.dart';
import 'notifications_screen.dart';

class DashboardScreen extends ConsumerWidget {
  const DashboardScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final profile = ref.watch(userProfileProvider).value;
    final user = ref.watch(authStateProvider).value;
    final preferredId = profile?.preferredStopId;
    final hour = DateTime.now().hour;
    final greeting = hour < 12
        ? 'Good morning'
        : hour < 18
            ? 'Good afternoon'
            : 'Good evening';
    final buses = ref.watch(busesListProvider);
    return Scaffold(
      body: SafeArea(
        child: ListView(
          key: const PageStorageKey('dashboard'),
          padding: const EdgeInsets.all(20),
          children: [
            Row(children: [
              Expanded(
                  child: Text(
                      '$greeting, ${profile?.name ?? user?.displayName ?? 'Student'}!',
                      style: Theme.of(context).textTheme.headlineSmall)),
              IconButton(
                tooltip: 'Notifications',
                onPressed: () => context.go('/home/notifications'),
                icon: const UnreadAlertBadge(
                    child: Icon(Icons.notifications_outlined)),
              ),
            ]),
            const Text('KRCT Campus Shuttles'),
            const SizedBox(height: 20),
            Text('Preferred boarding stop',
                style: Theme.of(context).textTheme.titleLarge),
            if (preferredId == null)
              ListTile(
                  title: const Text('Choose a boarding stop'),
                  onTap: () => context.go('/home/my-stops'))
            else ...[
              ref.watch(stopDetailsProvider(preferredId)).when(
                    data: (stop) => ListTile(
                        title: Text(stop.stopName),
                        onTap: () => context
                            .push('/stop/${Uri.encodeComponent(stop.stopId)}')),
                    error: (error, _) => TransitFailure(error,
                        () => ref.invalidate(stopDetailsProvider(preferredId))),
                    loading: () => const LinearProgressIndicator(),
                  ),
              StopArrivals(stopId: preferredId),
            ],
            const SizedBox(height: 20),
            Text('Quick Actions',
                style: Theme.of(context).textTheme.titleLarge),
            LayoutBuilder(builder: (context, constraints) {
              const gap = 8.0;
              final minWidth = MediaQuery.textScalerOf(context).scale(138);
              final columns = constraints.maxWidth >= 3 * minWidth + 2 * gap
                  ? 3
                  : constraints.maxWidth >= 2 * minWidth + gap
                      ? 2
                      : 1;
              final width =
                  (constraints.maxWidth - (columns - 1) * gap) / columns;
              return Wrap(spacing: gap, runSpacing: gap, children: [
                _action(context, width, 'Missed Bus?', Icons.directions_bus,
                    () => context.push('/missed-bus')),
                _action(context, width, 'My Stops', Icons.pin_drop_outlined,
                    () => context.go('/home/my-stops')),
                _action(context, width, 'All Routes', Icons.alt_route,
                    () => context.push('/routes')),
              ]);
            }),
            const SizedBox(height: 20),
            Text('Shuttles', style: Theme.of(context).textTheme.titleLarge),
            buses.when(
              loading: () => const LinearProgressIndicator(),
              error: (error, _) => TransitFailure(
                  error, () => ref.invalidate(busesListProvider)),
              data: (fleet) {
                if (fleet.isEmpty) {
                  return const Text('No registered shuttles are available.');
                }
                return ref.watch(studentTripsProvider(null)).when(
                      loading: () => const LinearProgressIndicator(),
                      error: (error, _) => TransitFailure(error,
                          () => ref.invalidate(studentTripsProvider(null))),
                      data: (trips) {
                        final active = trips
                            .where((trip) => trip.status == 'in_progress')
                            .map((trip) => trip.busId)
                            .toSet();
                        if (active.isEmpty) {
                          return const Text(
                              'No trip is currently in progress.');
                        }
                        return Column(children: [
                          for (final bus in fleet
                              .where((bus) => active.contains(bus.busId)))
                            ListTile(
                              title: Text(bus.busNumber),
                              subtitle:
                                  const Text('In progress · Track on Live Map'),
                              onTap: () => context.go(Uri(
                                      path: '/home/live-map',
                                      queryParameters: {'bus': bus.busId})
                                  .toString()),
                            ),
                        ]);
                      },
                    );
              },
            ),
          ],
        ),
      ),
    );
  }

  Widget _action(BuildContext context, double width, String label,
          IconData icon, VoidCallback onTap) =>
      SizedBox(
          width: width,
          child: Card(
              child: ListTile(
            title: Text(label),
            subtitle: Icon(icon, color: Theme.of(context).colorScheme.primary),
            onTap: onTap,
          )));
}
