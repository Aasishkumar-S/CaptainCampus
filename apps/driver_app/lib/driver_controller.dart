import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import 'staging.dart';
import 'driver_api.dart';
import 'gps_tracking.dart';

class DriverController extends ChangeNotifier {
  DriverController(
    this.auth,
    this.api,
    this.store,
    this.location, {
    int Function()? now,
    this.monotonicNow,
  }) : now = now ?? _clock {
    _authEvents = auth.changes.listen(_accountChanged);
    _gpsEvents = location.events.listen(
      _locationEvent,
      onError: (_) => unawaited(interrupt('GPS service unavailable.')),
    );
    _accountChanged(auth.uid);
  }
  static int _clock() => DateTime.now().millisecondsSinceEpoch;
  final DriverAuth auth;
  final DriverApi api;
  final PairingStore store;
  final LocationPort location;
  final int Function() now;
  final int Function()? monotonicNow;
  final Stopwatch _monotonic = Stopwatch()..start();
  int get _elapsed => monotonicNow?.call() ?? _monotonic.elapsedMilliseconds;
  late final StreamSubscription<String?> _authEvents;
  late final StreamSubscription<Json> _gpsEvents;
  Timer? _leaseTimer;
  Timer? _heartbeatTimer;
  Timer? _statusTimer;
  String? uid;
  Json? profile;
  Pairing? _pairing;
  bool _actionBusy = false;
  bool get busy => _actionBusy || _stopping;
  bool loading = true;
  bool connected = false;
  bool _disposed = false;
  bool _accountInitialized = false;
  int _accountGeneration = 0;
  int _trackGeneration = 0;
  int _refreshGeneration = 0;
  bool _stopping = false;
  int _deadline = 0;
  int _earliestSample = 0;
  String? _session;
  String? _tripId;
  String? _busId;
  bool _sending = false;
  bool _visible = true;
  AdaptiveGps _adaptive = AdaptiveGps();
  String? message;
  GpsFix? lastFix;
  int? lastUpdate;
  bool get sharing => _session != null;
  bool nativeTracking = false;
  bool get paired =>
      _pairing != null &&
      profile?['paired'] == true &&
      profile?['installationId'] == _pairing!.id;
  Json? get bus => profile?['bus'] as Json?;
  List<Json> get trips => (profile?['trips'] as List? ?? []).cast<Json>();
  Json? get activeTrip =>
      trips.where((t) => t['status'] == 'in_progress').firstOrNull;
  bool get mobile => bus?['trackingSource'] == 'mobile_gps';

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  void _accountChanged(String? value) {
    if (_accountInitialized && uid == value) return;
    _accountInitialized = true;
    final generation = ++_accountGeneration;
    unawaited(_stopLocal());
    uid = value;
    profile = null;
    _pairing = null;
    connected = false;
    loading = value != null;
    _actionBusy = false;
    lastFix = null;
    lastUpdate = null;
    _notify();
    if (value != null) unawaited(_initialize(value, generation));
  }

  Future<void> _initialize(String value, int generation) async {
    try {
      final saved = await store.read(value);
      if (generation != _accountGeneration) return;
      _pairing = saved;
      await refresh();
    } catch (_) {
      if (generation == _accountGeneration) message = 'Could not restore device pairing. Refresh or ask your administrator.';
    } finally {
      if (generation == _accountGeneration) {
        loading = false;
        _notify();
      }
    }
  }

  void setVisible(bool value) {
    _visible = value;
    _statusTimer?.cancel();
    if (value && uid != null) {
      unawaited(refresh());
      _scheduleStatus();
    }
  }

  void _scheduleStatus() {
    _statusTimer?.cancel();
    if (_visible && uid != null) {
      _statusTimer = Timer(const Duration(minutes: 1), () async {
        if (!busy && !sharing) await refresh();
        if (!_disposed) _scheduleStatus();
      });
    }
  }

  Future<void> refresh() async {
    final generation = _accountGeneration;
    final request = ++_refreshGeneration;
    final account = uid;
    if (account == null || busy) return;
    try {
      final data = await api.getMe();
      if (generation != _accountGeneration ||
          request != _refreshGeneration ||
          busy) {
        return;
      }
      if (data['driverId'] != account) {
        throw const DriverFailure('Driver authorization denied.', status: 403);
      }
      profile = data;
      connected = true;
      if (_pairing != null && !paired) {
        _pairing = null;
        await _stopLocal();
        await store.remove(account);
      }
      if (sharing &&
          (data['sessionId'] != _session ||
              activeTrip?['tripId'] != _tripId ||
              bus?['busId'] != _busId)) {
        await _stopLocal();
        message = 'Tracking authorization changed. Refresh the trip and resume only when authorized.';
      }
    } on DriverFailure catch (e) {
      if (generation != _accountGeneration ||
          request != _refreshGeneration ||
          busy) {
        return;
      }
      connected = false;
      message = e.message;
      if (e.denied) {
        await _stopLocal();
        profile = null;
        await auth.signOut();
      }
    } catch (_) {
      if (generation == _accountGeneration) {
        connected = false;
        message = 'Could not refresh trip information.';
      }
    } finally {
      if (generation == _accountGeneration) {
        loading = false;
        _notify();
        _scheduleStatus();
      }
    }
  }

  Future<void> signIn(String email, String password) async {
    if (busy) return;
    _actionBusy = true;
    message = null;
    _notify();
    try {
      await auth.signIn(email.trim(), password);
    } on DriverFailure catch (e) {
      message = e.message;
    } catch (_) {
      message = 'Sign-in unavailable.';
    } finally {
      _actionBusy = false;
      _notify();
    }
  }

  Future<void> pair(String code) async {
    if (busy || _stopping || uid == null || profile == null) return;
    final account = uid!;
    final generation = _accountGeneration;
    final clean = code.trim();
    if (!RegExp(r'^[A-Za-z0-9_-]{16}$').hasMatch(clean)) {
      message = 'Enter the 16-character pairing code from your administrator.';
      _notify();
      return;
    }
    ++_refreshGeneration;
    _actionBusy = true;
    message = null;
    _notify();
    try {
      final result = await api.pair(clean);
      await store.save(account, result);
      if (generation == _accountGeneration) _pairing = result;
    } on DriverFailure catch (e) {
      if (generation == _accountGeneration) message = e.message;
    } catch (_) {
      if (generation == _accountGeneration) message = 'Pairing could not be saved. Ask your administrator to revoke and re-pair.';
    } finally {
      if (generation == _accountGeneration) {
        _actionBusy = false;
        await refresh();
      }
    }
  }

  Future<void> startTrip(
    String id, {
    required bool consent,
    bool resume = false,
  }) async {
    if (busy || _stopping || !paired || !connected || sharing || !_visible) {
      return;
    }
    final generation = _accountGeneration;
    final account = uid;
    final pairing = _pairing!;
    final assignedBus = bus?['busId'] as String?;
    final needsGps = mobile;
    if (staging && needsGps && !const bool.fromEnvironment('PILOT_GPS_ENABLED')) {
      message = 'Location sharing is disabled in this staging build.';
      notifyListeners();
      return;
    }
    if (assignedBus == null) return;
    final trip = trips.where((trip) => trip['tripId'] == id).firstOrNull;
    if (trip == null ||
        (resume
            ? !needsGps || trip['status'] != 'in_progress'
            : !['scheduled', 'delayed'].contains(trip['status']))) {
      return;
    }
    ++_refreshGeneration;
    _actionBusy = true;
    message = null;
    _notify();
    try {
      if (needsGps && (!consent || !await location.readiness())) {
        throw const DriverFailure(
          'Enable precise GPS and notifications, and confirm location sharing consent.',
        );
      }
      if (generation != _accountGeneration || !_visible) return;
      final started = _elapsed;
      final result = await api.trip(id, resume ? 'resume' : 'start', {
        ...pairing.body,
        if (needsGps) ...{
          'gpsReady': true,
          'locationPermission': true,
          'consent': true,
        },
        if (resume) 'expectedVersion': profile?['trackingVersion'],
      });
      if (generation != _accountGeneration || account != uid) return;
      if (result['tripId'] != id || result['status'] != 'in_progress') {
        throw const DriverFailure(
          'Trip start could not be confirmed. Refresh trip status.',
        );
      }
      _recordTripStatus(id, 'in_progress');
      if (needsGps) {
        final session = result['sessionId'];
        if (session is! String || result['tripId'] != id) {
          throw const DriverFailure(
            'Tracking authorization could not be confirmed. Refresh trip status.',
          );
        }
        _session = session;
        _tripId = id;
        _busId = assignedBus;
        // Every server start/resume returns its original 60-second lease.
        final expiry = result['expiresAt'];
        _earliestSample = expiry is num ? expiry.toInt() - 60000 : 0;
        _adaptive = AdaptiveGps();
        lastFix = null;
        lastUpdate = null;
        final remaining = _remaining(result, started);
        if (remaining <= 0 || !_visible) {
          await interrupt(
            'Tracking authorization expired or the app left the foreground.',
          );
          return;
        }
        final track = ++_trackGeneration;
        _armLease(remaining);
        try {
          await location.start(remaining, track);
        } catch (_) {
          if (track == _trackGeneration) {
            await interrupt('Could not start visible GPS sharing.');
          }
        }
      }
    } on DriverFailure catch (e) {
      if (generation == _accountGeneration) message = e.message;
    } catch (_) {
      if (generation == _accountGeneration) {
        message =
            'Trip operation could not be confirmed. Refresh before retrying.';
      }
    } finally {
      if (generation == _accountGeneration) {
        _actionBusy = false;
        await refresh();
      }
    }
  }

  int _remaining(Json response, int started) {
    final expiry = response['expiresAt'];
    if (expiry is! num) return 0;
    // Limit by both the server's epoch and monotonic time since the request began.
    return math.min(expiry.toInt() - now(), 60000 - (_elapsed - started)) - 500;
  }

  void _recordTripStatus(String tripId, String status) {
    final current = profile;
    if (current == null) return;
    profile = {
      ...current,
      'trips': trips
          .map(
            (trip) =>
                trip['tripId'] == tripId ? {...trip, 'status': status} : trip,
          )
          .toList(),
    };
  }

  void _armLease(int remaining) {
    _leaseTimer?.cancel();
    _deadline = _elapsed + remaining;
    _leaseTimer = Timer(
      Duration(milliseconds: remaining),
      () => unawaited(
        interrupt(
          'Tracking authorization expired. Resume when safely stopped.',
        ),
      ),
    );
    _scheduleHeartbeat();
  }

  void _scheduleHeartbeat([Duration delay = const Duration(seconds: 25)]) {
    _heartbeatTimer?.cancel();
    if (sharing) {
      _heartbeatTimer = Timer(delay, () => unawaited(_heartbeat()));
    }
  }

  // A live, consented native service can request renewed authorization before
  // the first acceptable satellite fix. A heartbeat never submits coordinates.
  Future<void> _heartbeat() async {
    if (!sharing || _pairing == null || _elapsed >= _deadline) return;
    if (_sending || !nativeTracking) {
      _scheduleHeartbeat(const Duration(seconds: 5));
      return;
    }
    final generation = _trackGeneration;
    final started = _elapsed;
    _sending = true;
    try {
      final response = await api.heartbeat({
        ..._pairing!.body,
        'sessionId': _session,
        'tripId': _tripId,
        'busId': _busId,
        'timestamp': now(),
        'gpsReady': true,
        'locationPermission': true,
        'consent': true,
      });
      if (generation != _trackGeneration) return;
      if (response['renewed'] != true) {
        await interrupt('Tracking authorization no longer confirmed.');
        return;
      }
      if (!await _renewNative(response, started, generation)) return;
      connected = true;
      message = null;
    } on DriverFailure catch (e) {
      if (generation != _trackGeneration) return;
      connected = false;
      if (e.denied || e.status == 409) {
        await interrupt(
          'Tracking authorization changed. Refresh before resuming.',
        );
      } else {
        message = 'Connection unavailable. Retrying authorization while the current lease is valid.';
        _scheduleHeartbeat(const Duration(seconds: 5));
      }
    } catch (_) {
      if (generation == _trackGeneration) {
        connected = false;
        message = 'Connection unavailable. Retrying authorization while the current lease is valid.';
        _scheduleHeartbeat(const Duration(seconds: 5));
      }
    } finally {
      if (generation == _trackGeneration) {
        _sending = false;
        _notify();
      }
    }
  }

  Future<bool> _renewNative(Json response, int started, int generation) async {
    final remaining = _remaining(response, started);
    var renewed = false;
    if (_elapsed < _deadline && remaining > 0) {
      try {
        renewed = await location.renew(remaining, generation);
      } catch (_) {
        // Failure to confirm the native watchdog must close collection locally.
      }
    }
    if (!renewed) {
      if (generation == _trackGeneration) {
        await interrupt('Tracking authorization expired.');
      }
      return false;
    }
    if (generation != _trackGeneration) return false;
    final safeRemaining = _remaining(response, started);
    if (_elapsed >= _deadline || safeRemaining <= 0) {
      await interrupt('Tracking authorization expired.');
      return false;
    }
    _armLease(safeRemaining);
    return true;
  }

  void _locationEvent(Json event) {
    if (!sharing || event['generation'] != _trackGeneration) return;
    if (event['type'] == 'started') {
      nativeTracking = true;
      _notify();
      return;
    }
    if (event['type'] == 'stopped') {
      unawaited(
        interrupt('GPS sharing stopped: ${_stopReason(event['reason'])}.'),
      );
      return;
    }
    if (event['type'] == 'location') {
      try {
        unawaited(_send(GpsFix.fromEvent(event)));
      } catch (_) {
        /* Discard malformed native events. */
      }
    }
  }

  String _stopReason(Object? reason) => switch (reason) {
    'emergency_stop' => 'emergency stop',
    'lease_expired' => 'authorization expired',
    _ => 'location service or permission unavailable',
  };

  Future<void> _send(GpsFix fix) async {
    if (!sharing || _sending || _pairing == null || _elapsed >= _deadline) {
      return;
    }
    if (fix.timestamp < _earliestSample || !_adaptive.shouldSend(fix, now())) {
      return;
    }
    final generation = _trackGeneration;
    final started = _elapsed;
    _adaptive.lastAttemptAt = now();
    _sending = true;
    lastFix = fix;
    _notify();
    try {
      final response = await api.telemetry({
        ..._pairing!.body,
        'sessionId': _session,
        'busId': _busId,
        'tripId': _tripId,
        'source': 'phone_gps',
        ...fix.payload,
      });
      if (generation != _trackGeneration) return;
      if (_elapsed >= _deadline || response['recorded'] != true) {
        await interrupt('Tracking authorization no longer confirmed.');
        return;
      }
      if (!await _renewNative(response, started, generation)) return;
      _adaptive.lastAccepted = fix;
      lastUpdate = response['serverTimestamp'] as int?;
      connected = true;
      message = null;
    } on DriverFailure catch (e) {
      if (generation != _trackGeneration) return;
      connected = false;
      if (e.denied || e.status == 409) {
        await interrupt(
          'Tracking authorization changed. Refresh before resuming.',
        );
      } else {
        message = 'Location update unavailable. Retrying with fresh coordinates while authorized.';
      }
    } catch (_) {
      if (generation == _trackGeneration) {
        connected = false;
        message = 'Location update unavailable.';
      }
    } finally {
      if (generation == _trackGeneration) {
        _sending = false;
        _notify();
      }
    }
  }

  Future<void> _stopLocal() async {
    ++_trackGeneration;
    _leaseTimer?.cancel();
    _heartbeatTimer?.cancel();
    _session = null;
    _tripId = null;
    _busId = null;
    _sending = false;
    _deadline = 0;
    nativeTracking = false;
    lastFix = null;
    try {
      await location.stop();
    } catch (_) {
      /* Native watchdog still enforces the last deadline. */
    }
    _notify();
  }

  Future<void> interrupt(String reason) async {
    if (_stopping || !sharing) return;
    _stopping = true;
    ++_refreshGeneration;
    final trip = _tripId;
    final pairing = _pairing;
    final account = uid;
    message = reason;
    await _stopLocal();
    if (trip != null && pairing != null && account == uid) {
      try {
        await api.trip(trip, 'emergency-stop', pairing.body);
      } catch (_) {
        if (account == uid) {
          message =
              '$reason Server stop unconfirmed; the bounded lease will expire.';
        }
      }
    }
    _stopping = false;
    if (account == uid) {
      await refresh();
      _notify();
    }
  }

  Future<void> endTrip(String id) async {
    if (busy || _stopping || !paired) return;
    if (activeTrip?['tripId'] != id) return;
    final generation = _accountGeneration;
    final pair = _pairing!;
    ++_refreshGeneration;
    _actionBusy = true;
    message = null;
    _notify();
    await _stopLocal();
    try {
      if (generation == _accountGeneration) {
        final result = await api.trip(id, 'end', pair.body);
        if (generation == _accountGeneration &&
            result['tripId'] == id &&
            result['status'] == 'completed') {
          _recordTripStatus(id, 'completed');
        }
      }
    } on DriverFailure catch (e) {
      if (generation == _accountGeneration) message = e.message;
    } catch (_) {
      if (generation == _accountGeneration) {
        message = 'Trip end unconfirmed. Refresh before retrying.';
      }
    } finally {
      if (generation == _accountGeneration) {
        _actionBusy = false;
        await refresh();
      }
    }
  }

  Future<void> logout() async {
    if (busy) return;
    _actionBusy = true;
    _notify();
    try {
      if (sharing) {
        await interrupt('Location sharing stopped for logout.');
      } else {
        // A process restart can leave a previous server lease active even though
        // this process has never collected a fix. Fence it before local sign-out.
        final account = uid;
        final orphan = paired && mobile && profile?['sessionId'] != null
            ? (activeTrip?['tripId'] as String?)
            : null;
        final pairing = _pairing;
        await _stopLocal();
        if (orphan != null && pairing != null && account == uid) {
          try {
            await api.trip(orphan, 'emergency-stop', pairing.body);
          } catch (_) {
            message = 'Server stop unconfirmed; the bounded lease will expire.';
          }
        }
      }
      await auth.signOut();
    } catch (_) {
      message = 'Unable to sign out. Try again; local GPS sharing has stopped.';
    } finally {
      _actionBusy = false;
      _notify();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    ++_accountGeneration;
    _statusTimer?.cancel();
    _leaseTimer?.cancel();
    unawaited(_stopLocal());
    unawaited(_authEvents.cancel());
    unawaited(_gpsEvents.cancel());
    super.dispose();
  }
}
