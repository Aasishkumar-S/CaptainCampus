import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:permission_handler/permission_handler.dart'
    show openAppSettings;
import 'package:uuid/uuid.dart';

import '../../../core/constants/app_constants.dart';
import '../../../core/services/local_storage_service.dart';
import '../../auth/data/repositories/auth_repository.dart';
import 'student_notifications.dart';

abstract class PushPlatform {
  Future<void> initialize();
  Future<AuthorizationStatus> status();
  Future<AuthorizationStatus> requestPermission();
  Future<String?> getToken();
  Future<void> deleteToken();
  Future<bool> openSettings();
  Stream<void> get tokenChanges;
  Stream<void> get foregroundMessages;
  Stream<String?> get openedMessages;
  Future<String?> initialMessage();
}

class AndroidPushPlatform implements PushPlatform {
  FirebaseMessaging get _messaging => FirebaseMessaging.instance;

  @override
  Future<void> initialize() async {
    await _messaging.setAutoInitEnabled(false);
    await FlutterLocalNotificationsPlugin()
        .resolvePlatformSpecificImplementation<
            AndroidFlutterLocalNotificationsPlugin>()
        ?.createNotificationChannel(const AndroidNotificationChannel(
          AppConstants.notificationChannelId,
          AppConstants.notificationChannelName,
          description: 'Campus shuttle and service alerts',
        ));
  }

  @override
  Future<AuthorizationStatus> status() async =>
      (await _messaging.getNotificationSettings()).authorizationStatus;

  @override
  Future<AuthorizationStatus> requestPermission() async =>
      (await _messaging.requestPermission()).authorizationStatus;

  @override
  Future<String?> getToken() => _messaging.getToken();

  @override
  Future<void> deleteToken() => _messaging.deleteToken();

  @override
  Future<bool> openSettings() => openAppSettings();

  @override
  Stream<void> get tokenChanges => _messaging.onTokenRefresh.map((_) {});

  @override
  Stream<void> get foregroundMessages =>
      FirebaseMessaging.onMessage.map((_) {});

  @override
  Stream<String?> get openedMessages => FirebaseMessaging.onMessageOpenedApp
      .map((message) => notificationTapTarget(message.data));

  @override
  Future<String?> initialMessage() async {
    final event = await _messaging.getInitialMessage();
    return event == null ? null : notificationTapTarget(event.data) ?? '';
  }
}

final pushPlatformProvider = Provider<PushPlatform?>((ref) {
  if (AppConstants.useLocalEmulators ||
      kIsWeb ||
      defaultTargetPlatform != TargetPlatform.android) {
    return null;
  }
  return AndroidPushPlatform();
});

final pushRegistrationProvider = Provider<PushRegistration?>((ref) {
  final platform = ref.watch(pushPlatformProvider);
  return platform == null
      ? null
      : PushRegistration(
          platform,
          ref.watch(studentNotificationsRepositoryProvider),
          ref.watch(localStorageServiceProvider),
          () => ref.read(authRepositoryProvider).currentUser?.uid,
        );
});

const _installationKey = 'notifications.installation';
const _ownerKey = 'notifications.installationOwner';

class PushRegistration {
  PushRegistration(
      this.platform, this.repository, this.storage, this.currentUid);
  final PushPlatform platform;
  final StudentNotificationsRepository repository;
  final LocalStorageService storage;
  final String? Function() currentUid;
  Future<void> _tail = Future.value();
  Future<void>? _initialization;
  String? _loggingOut;
  static const _timeout = Duration(seconds: 5);

  Future<void> initialize() async {
    _initialization ??= platform.initialize().timeout(_timeout);
    try {
      await _initialization;
    } catch (_) {
      _initialization = null;
      rethrow;
    }
  }

  void sessionChanged(String? uid) {
    if (uid != _loggingOut) _loggingOut = null;
  }

  Future<void> sync(String uid, {bool requestPermission = false}) =>
      _serialize(() async {
        if (currentUid() != uid || _loggingOut == uid) return;
        await initialize();
        final owner = await storage.getString(_ownerKey);
        if (owner != null && owner != uid) {
          await platform.deleteToken().timeout(_timeout);
          await _clearBinding();
        }
        final preferences = await repository.preferences(uid);
        final permission = requestPermission && preferences.pushConsent
            ? await platform.requestPermission()
            : await platform.status().timeout(_timeout);
        if (currentUid() != uid || _loggingOut == uid) return;
        if (!preferences.pushConsent ||
            (permission != AuthorizationStatus.authorized &&
                permission != AuthorizationStatus.provisional)) {
          await _unlink(uid);
          return;
        }
        final token = await platform.getToken().timeout(_timeout);
        if (token == null || currentUid() != uid || _loggingOut == uid) return;
        final id =
            await storage.getString(_installationKey) ?? const Uuid().v4();
        if (!await storage.saveString(_installationKey, id) ||
            !await storage.saveString(_ownerKey, uid)) {
          throw StateError('The device registration could not be stored');
        }
        await repository.registerDevice(uid, id, token);
      });

  Future<void> prepareLogout(String uid) {
    _loggingOut = uid;
    return _serialize(() => _unlink(uid));
  }

  Future<void> cleanSignedOut() => _serialize(() async {
        if (currentUid() != null) return;
        final owner = await storage.getString(_ownerKey);
        if (owner != null) await _unlink(owner);
      });

  Future<void> _unlink(String uid) async {
    if (await storage.getString(_ownerKey) != uid) return;
    final id = await storage.getString(_installationKey);
    var unlinked = id == null;
    if (id != null && currentUid() == uid) {
      try {
        await repository.removeDevice(uid, id);
        unlinked = true;
      } catch (_) {}
    }
    try {
      await platform.deleteToken().timeout(_timeout);
      unlinked = true;
    } catch (_) {}
    if (!unlinked) throw StateError('Device removal could not be confirmed');
    await _clearBinding();
  }

  Future<void> _clearBinding() async {
    if (!await storage.remove(_installationKey) ||
        !await storage.remove(_ownerKey)) {
      throw StateError('The local device registration could not be cleared');
    }
  }

  Future<void> _serialize(Future<void> Function() next) {
    final operation = _tail.then((_) => next());
    _tail = operation.catchError((Object _) {});
    return operation;
  }
}
