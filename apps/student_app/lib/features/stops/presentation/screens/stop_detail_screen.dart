import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/network/transit_contract.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../../core/widgets/common/custom_snackbar.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../buses/presentation/providers/bus_providers.dart';
import '../../../routes/data/transit_catalog.dart';

class StopDetailScreen extends ConsumerStatefulWidget {
  const StopDetailScreen({super.key, required this.stopId});
  final String stopId;
  @override
  ConsumerState<StopDetailScreen> createState() => _StopDetailScreenState();
}

class _StopDetailScreenState extends ConsumerState<StopDetailScreen> {
  bool saving = false;
  Future<void> save(String? id) async {
    if (saving) return;
    setState(() => saving = true);
    try {
      await ref.read(preferredBoardingProvider)(id);
      if (mounted) {
        CustomSnackBar.showSuccess(context,
            id == null ? 'Preferred stop cleared.' : 'Preferred stop saved.');
      }
    } catch (error) {
      if (mounted) CustomSnackBar.showError(context, transitError(error));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final id = widget.stopId;
    final stop = ref.watch(stopDetailsProvider(id));
    final preferred =
        ref.watch(userProfileProvider).value?.preferredStopId == id;
    return Scaffold(
        appBar: AppBar(title: const Text('Stop Details')),
        body: stop.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (error, _) => Center(
              child: TransitFailure(
                  error, () => ref.invalidate(stopDetailsProvider(id)))),
          data: (value) =>
              ListView(padding: const EdgeInsets.all(20), children: [
            Text(value.stopName,
                style: Theme.of(context).textTheme.headlineSmall),
            if (value.landmark != null) Text(value.landmark!),
            const SizedBox(height: 16),
            if (preferred) ...[
              const Text('Your preferred boarding stop'),
              OutlinedButton(
                  onPressed: saving ? null : () => save(null),
                  child: const Text('Clear preferred stop')),
            ] else
              ref.watch(boardingStopsProvider).when(
                    loading: () => const LinearProgressIndicator(),
                    error: (error, _) => TransitFailure(
                        error, () => ref.invalidate(boardingStopsProvider)),
                    data: (eligible) => eligible.contains(id)
                        ? FilledButton(
                            onPressed: saving ? null : () => save(id),
                            child: const Text('Set as Preferred Stop'))
                        : const Text('This stop is not eligible for boarding.'),
                  ),
            const SizedBox(height: 16),
            StopArrivals(stopId: id),
          ]),
        ));
  }
}

class StopArrivals extends ConsumerWidget {
  const StopArrivals({super.key, required this.stopId, this.busId});
  final String stopId;
  final String? busId;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final routes = ref.watch(routesServingStopProvider(stopId));
    return routes.when(
      loading: () => const LinearProgressIndicator(),
      error: (error, _) => TransitFailure(
          error, () => ref.invalidate(routesServingStopProvider(stopId))),
      data: (items) {
        if (items.isEmpty) {
          return const Text('No available route serves this stop.');
        }
        return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (final route in items)
                _RouteArrivals(
                    params:
                        EtaQueryParams(stopId: stopId, routeId: route.routeId),
                    label: '${route.routeNumber} · ${route.routeName}',
                    busId: busId),
            ]);
      },
    );
  }
}

class _RouteArrivals extends ConsumerWidget {
  const _RouteArrivals({required this.params, required this.label, this.busId});
  final EtaQueryParams params;
  final String label;
  final String? busId;
  @override
  Widget build(BuildContext context, WidgetRef ref) => ListTile(
        title: Text(label),
        subtitle: ref.watch(etaProvider(params)).when(
              loading: () => const LinearProgressIndicator(),
              error: (error, _) => TransitFailure(
                  error, () => ref.invalidate(etaProvider(params))),
              data: (rows) {
                final selected =
                    rows.where((row) => busId == null || row.busId == busId);
                if (selected.isEmpty) {
                  return const Text('No eligible active trip at this stop.');
                }
                return Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final row in selected)
                        Text('${row.busNumber}: ${row.displayEta}'),
                    ]);
              },
            ),
      );
}
