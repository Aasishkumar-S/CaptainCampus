import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../buses/presentation/providers/bus_providers.dart';

class BoardingGuidance {
  const BoardingGuidance({required this.stopId, this.latitude, this.longitude});
  final String stopId;
  final double? latitude, longitude;
}

class WalkingDirectionsScreen extends ConsumerWidget {
  const WalkingDirectionsScreen({super.key, this.guidance});
  final BoardingGuidance? guidance;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final details = guidance;
    return Scaffold(
      appBar: AppBar(title: const Text('Boarding Guidance')),
      body: details == null
          ? const Center(
              child: Padding(
                  padding: EdgeInsets.all(24),
                  child: Text(
                      'Choose a boarding stop in Missed Bus Assistant to see guidance.')))
          : ref.watch(stopDetailsProvider(details.stopId)).when(
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (error, _) => Center(
                    child: TransitFailure(
                        error,
                        () => ref
                            .invalidate(stopDetailsProvider(details.stopId)))),
                data: (stop) =>
                    ListView(padding: const EdgeInsets.all(24), children: [
                  Text(stop.stopName,
                      style: Theme.of(context).textTheme.headlineSmall),
                  if (stop.landmark != null) Text(stop.landmark!),
                  const SizedBox(height: 16),
                  if (details.latitude != null && details.longitude != null)
                    Text(
                        '${Geolocator.distanceBetween(details.latitude!, details.longitude!, stop.latitude, stop.longitude).round()} m straight-line from your last shared location')
                  else
                    const Text(
                        'Current location was not shared. Distance is unavailable.'),
                  const SizedBox(height: 12),
                  const Text(
                      'A verified walking route and walking duration are unavailable. Straight-line distance does not show whether a route is walkable or a shuttle can be caught.'),
                  TextButton(
                      onPressed: () => context
                          .push('/stop/${Uri.encodeComponent(stop.stopId)}'),
                      child: const Text('View stop details')),
                ]),
              ),
    );
  }
}
