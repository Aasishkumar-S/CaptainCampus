import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/router/app_router.dart';
import '../../../core/router/student_navigation.dart';
import '../../auth/presentation/providers/auth_provider.dart';
import '../data/push_registration.dart';
import '../data/student_notifications.dart';
import 'notification_preferences_screen.dart';

class NotificationLifecycle extends ConsumerStatefulWidget {
  const NotificationLifecycle({super.key, required this.child});
  final Widget child;

  @override
  ConsumerState<NotificationLifecycle> createState() =>
      _NotificationLifecycleState();
}

class _NotificationLifecycleState extends ConsumerState<NotificationLifecycle> {
  final _subscriptions = <StreamSubscription<dynamic>>[];
  late final AppLifecycleListener _lifecycle;
  late final Timer _timer;
  late final GoRouter _router;
  bool _foreground = true;
  bool _authResolved = false;
  String? _owner;
  String? _openId;
  int _openGeneration = 0;

  @override
  void initState() {
    super.initState();
    _router = ref.read(appRouterProvider);
    _router.routerDelegate.addListener(_openWhenReady);
    final platform = ref.read(pushPlatformProvider);
    if (platform != null) {
      _run(ref.read(pushRegistrationProvider)?.initialize());
      _subscriptions.addAll([
        platform.foregroundMessages.listen((_) => _refresh()),
        platform.tokenChanges.listen((_) => _sync()),
        platform.openedMessages.listen((id) => _open(id ?? '')),
      ]);
      _run(platform.initialMessage().then((id) {
        if (mounted && id != null) _open(id);
      }));
    }
    _lifecycle = AppLifecycleListener(
      onResume: () {
        _foreground = true;
        _refresh();
        ref.invalidate(pushPermissionProvider);
        _sync();
      },
      onPause: () => _foreground = false,
    );
    _timer = Timer.periodic(const Duration(seconds: 45), (_) {
      if (_foreground) _refresh();
    });
  }

  void _run(Future<void>? operation) {
    if (operation != null) unawaited(operation.catchError((Object _) {}));
  }

  void _refresh() {
    if (_owner case final uid?) ref.invalidate(inboxForStudentProvider(uid));
  }

  void _sync() {
    if (_owner case final uid?) {
      _run(ref.read(pushRegistrationProvider)?.sync(uid));
    }
  }

  void _open(String id) {
    if (_authResolved && _owner == null) return;
    ++_openGeneration;
    final arrival = id.startsWith(arrivalTapPrefix);
    final noticeId = arrival ? id.substring(arrivalTapPrefix.length) : id;
    _openId = notificationIdPattern.hasMatch(noticeId) ? id : '';
    _openWhenReady();
  }

  void _openWhenReady() {
    final id = _openId;
    if (!mounted || _owner == null || id == null) return;
    final path = _router.routerDelegate.currentConfiguration.uri.path;
    if (!studentTabs.contains(path) &&
        StudentNavigation.safeDetail(path) == null &&
        path != '/walking-directions') {
      return;
    }
    _openId = null;
    final uid = _owner!;
    final generation = _openGeneration;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      bool current() =>
          mounted && _owner == uid && generation == _openGeneration;
      if (!current()) return;
      _refresh();
      if (id.startsWith(arrivalTapPrefix)) {
        final noticeId = id.substring(arrivalTapPrefix.length);
        try {
          final repository = ref.read(studentNotificationsRepositoryProvider);
          final destination = await repository.arrivalTracking(uid, noticeId);
          if (!current()) return;
          try {
            await repository.markRead(uid, noticeId);
          } catch (_) {/* Keep unread state if its write fails. */}
          if (!current()) return;
          _refresh();
          _router.go(destination.location);
          return;
        } catch (_) {
          if (!current()) return;
          _router.go(Uri(
              path: '/home/notifications',
              queryParameters: {'item': noticeId}).toString());
          return;
        }
      }
      _router.go(Uri(
        path: '/home/notifications',
        queryParameters: id.isEmpty ? null : {'item': id},
      ).toString());
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authStateProvider, (previous, current) {
      if (!current.hasValue) return;
      _authResolved = true;
      final uid = current.asData?.value?.uid;
      if (uid != null && uid == _owner) return;
      final registration = ref.read(pushRegistrationProvider);
      if (uid == null || (_owner != null && _owner != uid)) {
        _openId = null;
        ++_openGeneration;
      }
      if (_owner != null && _owner != uid) {
        _run(registration?.prepareLogout(_owner!));
      }
      _owner = uid;
      registration?.sessionChanged(uid);
      if (uid == null) _run(registration?.cleanSignedOut());
      _refresh();
      _sync();
      _openWhenReady();
    });
    return widget.child;
  }

  @override
  void dispose() {
    _router.routerDelegate.removeListener(_openWhenReady);
    _timer.cancel();
    _lifecycle.dispose();
    for (final subscription in _subscriptions) {
      unawaited(subscription.cancel());
    }
    super.dispose();
  }
}
