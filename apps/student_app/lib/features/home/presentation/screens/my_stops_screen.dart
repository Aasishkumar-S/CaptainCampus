import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../../core/widgets/common/custom_snackbar.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../buses/presentation/providers/bus_providers.dart';

class MyStopsScreen extends ConsumerStatefulWidget {
  const MyStopsScreen({super.key});
  @override
  ConsumerState<MyStopsScreen> createState() => _MyStopsScreenState();
}

class _MyStopsScreenState extends ConsumerState<MyStopsScreen> {
  String search = '';
  bool favoritesOnly = false;
  @override
  Widget build(BuildContext context) {
    final stops = ref.watch(activeStopsProvider);
    final favorites = ref.watch(favoriteStopsProvider).asData?.value ?? [];
    final preferred = ref.watch(userProfileProvider).value?.preferredStopId;
    return Scaffold(
      appBar: AppBar(title: const Text('My Stops')),
      body: Column(children: [
        Padding(
            padding: const EdgeInsets.all(16),
            child: TextField(
              onChanged: (value) =>
                  setState(() => search = value.trim().toLowerCase()),
              decoration: const InputDecoration(
                  labelText: 'Search stops', prefixIcon: Icon(Icons.search)),
            )),
        FilterChip(
            label: const Text('Favorites only'),
            selected: favoritesOnly,
            onSelected: (value) => setState(() => favoritesOnly = value)),
        Expanded(
            child: stops.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (error, _) => Center(
              child: TransitFailure(
                  error, () => ref.invalidate(activeStopsProvider))),
          data: (catalog) {
            final visible = catalog
                .where((stop) =>
                    (!favoritesOnly || favorites.contains(stop.stopId)) &&
                    '${stop.stopName} ${stop.landmark ?? ''}'
                        .toLowerCase()
                        .contains(search))
                .toList();
            if (visible.isEmpty) {
              return const Center(child: Text('No matching stops.'));
            }
            return ListView(
                key: const PageStorageKey('student-stops'),
                children: [
                  for (final stop in visible)
                    ListTile(
                      title: Text(stop.stopName),
                      subtitle: Text(stop.stopId == preferred
                          ? 'Preferred boarding stop'
                          : stop.landmark ?? ''),
                      trailing: IconButton(
                        tooltip: favorites.contains(stop.stopId)
                            ? 'Remove favorite'
                            : 'Add favorite',
                        icon: Icon(favorites.contains(stop.stopId)
                            ? Icons.star
                            : Icons.star_border),
                        onPressed: () async {
                          try {
                            await ref
                                .read(favoriteStopsProvider.notifier)
                                .toggleFavorite(stop.stopId);
                          } catch (_) {
                            if (context.mounted) {
                              CustomSnackBar.showError(
                                  context, 'Could not save the favorite.');
                            }
                          }
                        },
                      ),
                      onTap: () => context
                          .push('/stop/${Uri.encodeComponent(stop.stopId)}'),
                    ),
                ]);
          },
        )),
      ]),
    );
  }
}
