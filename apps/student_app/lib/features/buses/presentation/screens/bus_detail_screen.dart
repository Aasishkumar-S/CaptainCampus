import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../stops/presentation/screens/stop_detail_screen.dart';
import '../providers/bus_providers.dart';

class BusDetailScreen extends ConsumerWidget {
  const BusDetailScreen({super.key, required this.busId});
  final String busId;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final preferred = ref.watch(userProfileProvider).value?.preferredStopId;
    final positions = ref.watch(liveLocationsStreamProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Bus Details')),
      body: ref.watch(busDetailsProvider(busId)).when(
            loading: () => const Center(child: CircularProgressIndicator()),
            error: (error, _) => Center(
                child: TransitFailure(
                    error, () => ref.invalidate(busDetailsProvider(busId)))),
            data: (bus) =>
                ListView(padding: const EdgeInsets.all(20), children: [
              Text(bus.busNumber,
                  style: Theme.of(context).textTheme.headlineSmall),
              Text(bus.displayPlate),
              Text(bus.capacity > 0
                  ? 'Capacity: ${bus.capacity} seats'
                  : 'Capacity unavailable'),
              if ((positions.asData?.value[busId]?.routeId ??
                      bus.currentRouteId)
                  case final routeId?)
                ref.watch(routeDetailsProvider(routeId)).when(
                      data: (route) =>
                          Text('${route.routeNumber} · ${route.routeName}'),
                      loading: () => const Text('Loading assigned route…'),
                      error: (error, _) => TransitFailure(error,
                          () => ref.invalidate(routeDetailsProvider(routeId))),
                    )
              else
                const Text('No route assignment available'),
              positions.when(
                data: (values) {
                  final location = values[busId];
                  if (location == null) {
                    return const Text('Bus location unavailable');
                  }
                  final update = localTransitTime(location.timestamp);
                  return Text(
                      '${location.isSimulated ? 'Simulated · ' : ''}${location.isStale ? 'Stale GPS' : 'Fresh GPS'} · $update');
                },
                loading: () => const Text('Checking bus location…'),
                error: (error, _) => TransitFailure(
                    error, () => ref.invalidate(liveLocationsStreamProvider)),
              ),
              FilledButton(
                  onPressed: () => context.go(Uri(
                      path: '/home/live-map',
                      queryParameters: {'bus': busId}).toString()),
                  child: const Text('Track on Live Map')),
              if (preferred != null)
                StopArrivals(stopId: preferred, busId: busId),
            ]),
          ),
    );
  }
}
