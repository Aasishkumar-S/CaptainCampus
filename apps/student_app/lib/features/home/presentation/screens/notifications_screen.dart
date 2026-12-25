import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/widgets/common/transit_widgets.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../notifications/data/student_notifications.dart';

class NotificationsScreen extends ConsumerStatefulWidget {
  const NotificationsScreen({super.key, this.selectedId});
  final String? selectedId;

  @override
  ConsumerState<NotificationsScreen> createState() =>
      _NotificationsScreenState();
}

class _NotificationsScreenState extends ConsumerState<NotificationsScreen> {
  bool _saving = false;
  String? _error;

  Future<void> _mark(String uid, {String? id}) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    final repo = ref.read(studentNotificationsRepositoryProvider);
    try {
      if (id == null) {
        await repo.markAllRead(uid);
      } else {
        await repo.markRead(uid, id);
      }
      if (_stillSignedIn(uid)) ref.invalidate(inboxForStudentProvider(uid));
    } catch (_) {
      if (_stillSignedIn(uid)) {
        setState(() => _error = 'Read status could not be saved. Try again.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  bool _stillSignedIn(String uid) =>
      mounted && ref.read(authStateProvider).asData?.value?.uid == uid;

  Future<void> _track(String uid, StudentNotice item) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final repo = ref.read(studentNotificationsRepositoryProvider);
      final destination = await repo.arrivalTracking(uid, item.id);
      if (!_stillSignedIn(uid)) return;
      if (!item.isRead) {
        try {
          await repo.markRead(uid, item.id);
        } catch (_) {/* Preserve unread status if saving failed. */}
      }
      if (!_stillSignedIn(uid)) return;
      ref.invalidate(inboxForStudentProvider(uid));
      if (mounted) context.go(destination.location);
    } catch (_) {
      if (_stillSignedIn(uid)) {
        setState(() => _error =
            'This bus alert is no longer available. Refresh Notifications.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final uid = ref
        .watch(authStateProvider.select((state) => state.asData?.value?.uid));
    final inbox = ref.watch(studentInboxProvider);
    final selected = widget.selectedId;
    final unread = inbox.valueOrNull?.unreadCount ?? 0;
    return Scaffold(
      appBar: AppBar(title: const Text('Notifications'), actions: [
        IconButton(
          tooltip: 'Refresh notifications',
          onPressed: uid == null
              ? null
              : () => ref.invalidate(inboxForStudentProvider(uid)),
          icon: const Icon(Icons.refresh),
        ),
      ]),
      body: Column(children: [
        Align(
          alignment: AlignmentDirectional.centerEnd,
          child: TextButton(
            onPressed: _saving ||
                    inbox.isLoading ||
                    inbox.hasError ||
                    unread == 0 ||
                    uid == null
                ? null
                : () => _mark(uid),
            child: const Text('Mark all read'),
          ),
        ),
        Expanded(
            child: inbox.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (_, __) => Center(
              child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              const Text('Notifications could not be loaded.'),
              if (uid != null)
                TextButton(
                  onPressed: () => ref.invalidate(inboxForStudentProvider(uid)),
                  child: const Text('Retry'),
                ),
            ]),
          )),
          data: (state) {
            final items = state.items;
            final highlighted =
                items.where((item) => item.id == selected).firstOrNull;
            return RefreshIndicator(
              onRefresh: () async {
                if (uid == null) return;
                try {
                  ref.invalidate(inboxForStudentProvider(uid));
                  await ref.read(inboxForStudentProvider(uid).future);
                } catch (_) {}
              },
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.all(16),
                children: [
                  if (_error case final error?)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(error,
                          style: TextStyle(
                              color: Theme.of(context).colorScheme.error)),
                    ),
                  if (selected != null && highlighted == null)
                    const Padding(
                        padding: EdgeInsets.only(bottom: 12),
                        child:
                            Text('This notification is no longer available.')),
                  if (items.isEmpty) const Text('No notifications yet.'),
                  if (highlighted != null)
                    _card(highlighted, uid, highlighted: true),
                  for (final item in items.where((item) => item.id != selected))
                    _card(item, uid),
                ],
              ),
            );
          },
        )),
      ]),
    );
  }

  Widget _card(StudentNotice item, String? uid, {bool highlighted = false}) {
    final theme = Theme.of(context);
    final metadata = [
      if (item.severity case final category?) category.replaceAll('_', ' '),
      if (item.timestamp case final timestamp?) localTransitTime(timestamp),
      ...item.routeNames,
      ...item.stopNames,
    ];
    return Card(
      color: highlighted ? theme.colorScheme.primaryContainer : null,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(item.title, style: theme.textTheme.titleMedium),
          if (metadata.isNotEmpty)
            Text(metadata.join(' · '), style: theme.textTheme.bodySmall),
          const SizedBox(height: 8),
          Text(item.message),
          if (item.type == 'bus_approaching')
            TextButton.icon(
                onPressed:
                    _saving || uid == null ? null : () => _track(uid, item),
                icon: const Icon(Icons.directions_bus),
                label: const Text('Track bus')),
          if (!item.isRead)
            TextButton.icon(
              onPressed:
                  _saving || uid == null ? null : () => _mark(uid, id: item.id),
              icon: const Icon(Icons.mark_email_read_outlined),
              label: const Text('Mark as read'),
            )
          else
            Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('Read', style: theme.textTheme.bodySmall)),
        ]),
      ),
    );
  }
}

class UnreadAlertBadge extends ConsumerWidget {
  const UnreadAlertBadge({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unread = ref.watch(unreadNotificationsProvider);
    if (unread == 0) return child;
    return Badge(
      label: Text('$unread'),
      child: child,
    );
  }
}
