import 'package:firebase_messaging/firebase_messaging.dart'
    show AuthorizationStatus;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../features/auth/presentation/providers/auth_provider.dart';
import '../data/push_registration.dart';
import '../data/student_notifications.dart';

class NotificationPreferencesScreen extends ConsumerStatefulWidget {
  const NotificationPreferencesScreen({super.key});

  @override
  ConsumerState<NotificationPreferencesScreen> createState() =>
      _NotificationPreferencesScreenState();
}

class _NotificationPreferencesScreenState
    extends ConsumerState<NotificationPreferencesScreen> {
  bool _saving = false;
  String? _message;
  bool _failure = false;

  Future<void> _save(String uid, String key, bool enabled) async {
    if (_saving) return;
    _start();
    try {
      await ref
          .read(studentNotificationsRepositoryProvider)
          .savePreferences(uid, {key: enabled});
      if (!_current(uid)) return;
      ref.invalidate(studentNotificationPreferencesProvider(uid));
      var message = 'Preference saved.';
      if (key == 'pushConsent') {
        try {
          await ref
              .read(pushRegistrationProvider)
              ?.sync(uid, requestPermission: enabled);
        } catch (_) {
          message =
              'Preference saved. The device registration could not be confirmed.';
        }
        if (mounted) ref.invalidate(pushPermissionProvider);
      }
      if (_current(uid)) setState(() => _message = message);
    } catch (_) {
      if (_current(uid)) {
        setState(() {
          _message = 'The preference could not be saved. Try again.';
          _failure = true;
        });
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  void _start() => setState(() {
        _saving = true;
        _message = null;
        _failure = false;
      });
  bool _current(String uid) =>
      mounted && ref.read(authStateProvider).asData?.value?.uid == uid;

  Future<void> _checkDevice(String uid,
      {bool requestPermission = false}) async {
    if (_saving) return;
    _start();
    try {
      await ref
          .read(pushRegistrationProvider)
          ?.sync(uid, requestPermission: requestPermission);
      if (_current(uid)) ref.invalidate(pushPermissionProvider);
    } catch (_) {
      if (_current(uid)) {
        setState(() {
          _message = 'Device registration could not be confirmed. Try again.';
          _failure = true;
        });
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final uid = ref
        .watch(authStateProvider.select((state) => state.asData?.value?.uid));
    final platform = ref.watch(pushPlatformProvider);
    final permission = ref.watch(pushPermissionProvider);
    final settings = uid == null
        ? null
        : ref.watch(studentNotificationPreferencesProvider(uid));
    return Scaffold(
      appBar: AppBar(title: const Text('Notification Preferences')),
      body: settings == null
          ? const Center(
              child: Text('Sign in to manage notification preferences.'))
          : settings.when(
              loading: () => const Center(child: CircularProgressIndicator()),
              error: (_, __) => Center(
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                const Text('Notification preferences could not be loaded.'),
                TextButton(
                    onPressed: () => ref.invalidate(
                        studentNotificationPreferencesProvider(uid!)),
                    child: const Text('Retry')),
              ])),
              data: (data) =>
                  ListView(padding: const EdgeInsets.all(16), children: [
                if (_message case final message?)
                  ListTile(
                    title: Text(message,
                        style: TextStyle(
                            color: _failure
                                ? Theme.of(context).colorScheme.error
                                : null)),
                    dense: true,
                  ),
                _toggle(uid!, data, 'pushConsent', 'Push notifications',
                    'Allow push notifications for this account.'),
                ListTile(
                  title: const Text('Android notification permission'),
                  subtitle: Text(platform == null
                      ? 'Unavailable in this environment.'
                      : permission.when(
                          loading: () => 'Checking permission…',
                          error: (_, __) => 'Permission status unavailable.',
                          data: (status) => switch (status) {
                            AuthorizationStatus.authorized ||
                            AuthorizationStatus.provisional =>
                              'Allowed',
                            AuthorizationStatus.denied =>
                              'Blocked or not granted',
                            _ => 'Not granted',
                          },
                        )),
                ),
                if (platform != null)
                  Wrap(spacing: 8, children: [
                    TextButton(
                      onPressed: data.pushConsent && !_saving
                          ? () => _checkDevice(uid, requestPermission: true)
                          : null,
                      child: const Text('Check device registration'),
                    ),
                    TextButton(
                        onPressed: () async {
                          try {
                            if (await platform.openSettings()) return;
                          } catch (_) {}
                          if (mounted) {
                            setState(() {
                              _message = 'System settings could not be opened.';
                              _failure = true;
                            });
                          }
                        },
                        child: const Text('Open system settings')),
                  ]),
                const Divider(),
                _toggle(uid, data, 'announcements', 'Campus announcements',
                    'General, route and boarding stop announcements.'),
                _toggle(
                    uid,
                    data,
                    'busApproaching',
                    'Bus arrival notifications',
                    'One reminder when your bus is about five minutes from your preferred boarding stop.'),
                _toggle(uid, data, 'routeChanges', 'Route changes',
                    'Preference for route updates.'),
                _toggle(uid, data, 'delays', 'Delays',
                    'Preference for service delay updates.'),
                _toggle(uid, data, 'cancellations', 'Cancellations',
                    'Preference for service cancellation updates.'),
                const ListTile(
                  title: Text('Arrival alert timing'),
                  subtitle: Text(
                      '5 minutes · Requires fresh GPS, an active trip, and your preferred route and boarding stop.'),
                ),
              ]),
            ),
    );
  }

  Widget _toggle(String uid, StudentNotificationPreferences data, String key,
          String title, String subtitle) =>
      SwitchListTile(
        title: Text(title),
        subtitle: Text(subtitle),
        value: data.values[key] == true,
        onChanged: _saving ? null : (enabled) => _save(uid, key, enabled),
      );
}

final pushPermissionProvider =
    FutureProvider.autoDispose<AuthorizationStatus?>((ref) {
  return ref.watch(pushPlatformProvider)?.status();
});
