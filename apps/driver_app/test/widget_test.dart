import 'dart:async';

import 'package:driver/driver_api.dart';
import 'package:driver/driver_controller.dart';
import 'package:driver/gps_tracking.dart';
import 'package:driver/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class FakeAuth implements DriverAuth {
  FakeAuth([this.uid]);
  @override
  String? uid;
  final stream = StreamController<String?>.broadcast();
  @override
  Stream<String?> get changes => stream.stream;
  @override
  Future<void> signIn(String email, String password) async {
    uid = 'driver-1';
    stream.add(uid);
  }

  @override
  Future<void> signOut() async {
    uid = null;
    stream.add(null);
  }

  @override
  Future<String?> token(bool refresh) async =>
      uid == null ? null : 'test-token';
}

class FakeStore implements PairingStore {
  final values = <String, Pairing>{};
  @override
  Future<Pairing?> read(String uid) async => values[uid];
  @override
  Future<void> save(String uid, Pairing pairing) async {
    values[uid] = pairing;
  }

  @override
  Future<void> remove(String uid) async {
    values.remove(uid);
  }
}

class FakeGps implements LocationPort {
  final stream = StreamController<Json>.broadcast();
  bool ready = true;
  bool active = false;
  int starts = 0, stops = 0, renewals = 0;
  int generation = 0;
  @override
  Stream<Json> get events => stream.stream;
  @override
  Future<bool> readiness() async => ready;
  @override
  Future<void> start(int leaseMs, int generation) async {
    expect(leaseMs, inInclusiveRange(1, 60000));
    active = true;
    starts++;
    this.generation = generation;
    stream.add({'type': 'started', 'generation': generation});
  }

  @override
  Future<bool> renew(int leaseMs, int generation) async {
    renewals++;
    return active && generation == this.generation;
  }

  @override
  Future<void> stop() async {
    active = false;
    stops++;
  }

  void emit(GpsFix fix) => stream.add({
    'type': 'location',
    'generation': generation,
    ...fix.payload,
    'speed': fix.speed,
    'speedAccuracy': fix.speedAccuracy,
  });
  void permissionLost() {
    active = false;
    stream.add({
      'type': 'stopped',
      'reason': 'permission_or_gps_lost',
      'generation': generation,
    });
  }
}

class FakeApi implements DriverApi {
  FakeApi(this.auth, this.now);
  final FakeAuth auth;
  final int Function() now;
  bool authorized = true, paired = true, mobile = true;
  String state = 'scheduled';
  String? session;
  String version = 'v1';
  String? interruption;
  int leaseMs = 60000;
  DriverFailure? telemetryError;
  DriverFailure? heartbeatError;
  Completer<Json>? pendingHeartbeat;
  Completer<Json>? pendingTelemetry;
  final operations = <String>[];
  final samples = <Json>[];
  final heartbeats = <Json>[];
  int pairCalls = 0;
  @override
  Future<Json> getMe() async {
    if (!authorized) {
      throw const DriverFailure('Driver authorization denied.', status: 403);
    }
    return {
      'driverId': auth.uid,
      'name': 'Synthetic Driver',
      'paired': paired,
      'installationId': paired ? 'installation' : null,
      'bus': {
        'busId': 'bus-1',
        'busNumber': 'Synthetic Bus',
        'trackingSource': mobile ? 'mobile_gps' : 'esp32',
      },
      'trips': [
        {'tripId': 'trip-1', 'status': state, 'routeName': 'Synthetic Route'},
      ],
      'sessionId': session,
      'trackingVersion': version,
      'interruption': interruption,
    };
  }

  @override
  Future<Pairing> pair(String code) async {
    pairCalls++;
    paired = true;
    return const Pairing('installation', 'synthetic-proof');
  }

  @override
  Future<Json> trip(String id, String action, Json body) async {
    operations.add(action);
    expect(body['installationId'], 'installation');
    if (action == 'start' || action == 'resume') {
      if (mobile) {
        expect(body['gpsReady'], true);
        expect(body['locationPermission'], true);
        expect(body['consent'], true);
      }
      if (action == 'resume') expect(body['expectedVersion'], version);
      state = 'in_progress';
      session = mobile ? 'session' : null;
      return {
        'tripId': id,
        'status': state,
        'sessionId': session,
        'expiresAt': now() + leaseMs,
      };
    }
    session = null;
    interruption = action;
    version = 'v2';
    if (action == 'end') state = 'completed';
    return {'tripId': id, 'status': state};
  }

  @override
  Future<Json> telemetry(Json body) async {
    samples.add(body);
    if (pendingTelemetry != null) return pendingTelemetry!.future;
    if (telemetryError != null) throw telemetryError!;
    return {
      'recorded': true,
      'serverTimestamp': now(),
      'expiresAt': now() + leaseMs,
    };
  }

  @override
  Future<Json> heartbeat(Json body) async {
    heartbeats.add(body);
    if (pendingHeartbeat != null) return pendingHeartbeat!.future;
    if (heartbeatError != null) throw heartbeatError!;
    return {'renewed': true, 'expiresAt': now() + leaseMs};
  }
}

class Harness {
  Harness({
    bool signedIn = true,
    bool paired = true,
    bool virtualClock = false,
  }) {
    auth = FakeAuth(signedIn ? 'driver-1' : null);
    api = FakeApi(auth, () => now)..paired = paired;
    if (paired) {
      store.values['driver-1'] = const Pairing(
        'installation',
        'synthetic-proof',
      );
    }
    controller = DriverController(
      auth,
      api,
      store,
      gps,
      now: () => now,
      monotonicNow: virtualClock ? () => now - 1800000000000 : null,
    );
  }
  int now = 1800000000000;
  late final FakeAuth auth;
  late final FakeApi api;
  final store = FakeStore();
  final gps = FakeGps();
  late final DriverController controller;
  Future<void> settle() async {
    for (var i = 0; i < 8; i++) {
      await Future<void>.delayed(Duration.zero);
    }
  }

  Future<void> close() async {
    controller.dispose();
    await auth.stream.close();
    await gps.stream.close();
  }

  GpsFix fix({
    double lat = 10,
    double accuracy = 10,
    int age = 0,
    double? speed,
    double? speedAccuracy,
  }) => GpsFix(
    lat,
    78,
    accuracy,
    now - age,
    speed: speed,
    speedAccuracy: speedAccuracy,
  );
}

void main() {
  testWidgets(
    'delayed first fix renews online lease without publishing coordinates',
    (tester) async {
      final h = Harness(virtualClock: true);
      await tester.pump();
      await h.controller.startTrip('trip-1', consent: true);
      await tester.pump();
      for (var i = 0; i < 3; i++) {
        h.now += 25000;
        await tester.pump(const Duration(seconds: 25));
        await tester.pump();
        h.gps.emit(h.fix(accuracy: 150));
        await tester.pump();
      }
      expect(h.api.heartbeats.length, 3);
      expect(
        h.api.heartbeats.every(
          (body) =>
              !body.containsKey('latitude') && body['sessionId'] == 'session',
        ),
        true,
      );
      expect(h.api.samples, isEmpty);
      expect(h.controller.lastUpdate, isNull);
      expect(h.gps.active, true);
      h.gps.emit(h.fix());
      await tester.pump();
      expect(h.api.samples.length, 1);
      expect(h.controller.lastUpdate, h.now);
      await h.controller.endTrip('trip-1');
      await h.close();
    },
  );

  testWidgets(
    'heartbeat recovers within lease but offline expiry stops collection',
    (tester) async {
      final h = Harness(virtualClock: true);
      await tester.pump();
      await h.controller.startTrip('trip-1', consent: true);
      await tester.pump();
      h.api.heartbeatError = const DriverFailure('offline');
      h.now += 25000;
      await tester.pump(const Duration(seconds: 25));
      expect(h.controller.connected, false);
      h.api.heartbeatError = null;
      h.now += 5000;
      await tester.pump(const Duration(seconds: 5));
      expect(h.controller.connected, true);
      expect(h.gps.active, true);
      h.api.heartbeatError = const DriverFailure('offline');
      for (var i = 0; i < 12; i++) {
        h.now += 5000;
        await tester.pump(const Duration(seconds: 5));
      }
      expect(h.controller.sharing, false);
      expect(h.gps.active, false);
      expect(h.api.samples, isEmpty);
      await h.close();
    },
  );

  testWidgets(
    'revoked heartbeat and late response after permission loss fail closed',
    (tester) async {
      final h = Harness(virtualClock: true);
      await tester.pump();
      await h.controller.startTrip('trip-1', consent: true);
      await tester.pump();
      h.api.heartbeatError = const DriverFailure('revoked', status: 403);
      h.now += 25000;
      await tester.pump(const Duration(seconds: 25));
      expect(h.gps.active, false);
      expect(h.controller.sharing, false);
      h.api.heartbeatError = null;
      await h.controller.startTrip('trip-1', consent: true, resume: true);
      await tester.pump();
      final pending = Completer<Json>();
      h.api.pendingHeartbeat = pending;
      h.now += 25000;
      await tester.pump(const Duration(seconds: 25));
      h.gps.permissionLost();
      await tester.pump();
      pending.complete({'renewed': true, 'expiresAt': h.now + 60000});
      await tester.pump();
      expect(h.gps.active, false);
      expect(h.controller.sharing, false);
      expect(h.gps.renewals, 0);
      await h.close();
    },
  );
  test(
    'logout after a process restart fences the previous server lease',
    () async {
      final h = Harness();
      addTearDown(h.close);
      h.api.state = 'in_progress';
      h.api.session = 'previous-process-session';
      await h.settle();
      expect(h.controller.sharing, false);
      await h.controller.logout();
      await h.settle();
      expect(h.api.operations, ['emergency-stop']);
      expect(h.auth.uid, isNull);
      expect(h.gps.starts, 0);
    },
  );
  testWidgets(
    'compact phone keeps the pairing and navigation controls usable',
    (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final h = Harness(paired: false);
      await tester.pumpWidget(
        DriverApp(controller: h.controller, mapTiles: false),
      );
      await tester.pumpAndSettle();
      expect(find.text('Pair device'), findsOneWidget);
      expect(find.text('Profile'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.tap(find.text('Profile'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Sign out'), 120);
      expect(find.text('Sign out'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      await h.auth.stream.close();
      await h.gps.stream.close();
    },
  );

  test(
    'pre-session fixes and events from a prior native generation are discarded',
    () async {
      final h = Harness();
      addTearDown(h.close);
      await h.settle();
      await h.controller.startTrip('trip-1', consent: true);
      h.gps.emit(h.fix(age: 1000));
      await h.settle();
      expect(h.api.samples, isEmpty);
      final previousGeneration = h.gps.generation;
      await h.controller.interrupt('Emergency stop');
      h.now += 5000;
      await h.controller.startTrip('trip-1', consent: true, resume: true);
      h.gps.stream.add({
        'type': 'location',
        'generation': previousGeneration,
        ...h.fix().payload,
      });
      h.gps.stream.add({
        'type': 'stopped',
        'generation': previousGeneration,
        'reason': 'emergency_stop',
      });
      await h.settle();
      expect(h.controller.sharing, true);
      expect(h.api.samples, isEmpty);
      h.gps.emit(h.fix());
      await h.settle();
      expect(h.api.samples.length, 1);
    },
  );

  testWidgets(
    'known lease expiry stops sampling even without a new GPS event',
    (tester) async {
      final h = Harness();
      await tester.pump();
      h.api.leaseMs = 2000;
      await h.controller.startTrip('trip-1', consent: true);
      await tester.pump();
      expect(h.gps.active, true);
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(h.gps.active, false);
      expect(h.api.operations.last, 'emergency-stop');
      h.controller.dispose();
      await h.auth.stream.close();
      await h.gps.stream.close();
    },
  );

  test(
    'late telemetry response cannot renew after an emergency stop',
    () async {
      final h = Harness();
      addTearDown(h.close);
      await h.settle();
      await h.controller.startTrip('trip-1', consent: true);
      final response = Completer<Json>();
      h.api.pendingTelemetry = response;
      h.gps.emit(h.fix());
      await h.settle();
      expect(h.api.samples.length, 1);
      await h.controller.interrupt('Emergency stop');
      response.complete({
        'recorded': true,
        'serverTimestamp': h.now,
        'expiresAt': h.now + 60000,
      });
      await h.settle();
      expect(h.gps.renewals, 0);
      expect(h.controller.sharing, false);
      expect(h.api.operations.last, 'emergency-stop');
    },
  );

  test(
    'revoked installation is removed and account changes cannot reuse pairing',
    () async {
      final h = Harness();
      addTearDown(h.close);
      await h.settle();
      await h.controller.startTrip('trip-1', consent: true);
      h.api.paired = false;
      h.api.session = null;
      await h.controller.refresh();
      expect(h.controller.sharing, false);
      expect(h.store.values, isEmpty);
      h.auth.uid = 'different-driver';
      h.auth.stream.add(h.auth.uid);
      await h.settle();
      expect(h.controller.paired, false);
      expect(h.gps.starts, 1);
    },
  );

  test('adaptive GPS rejects stale and inaccurate fixes and filters stationary jitter', () {
    final h = Harness();
    addTearDown(h.close);
    final gps = AdaptiveGps();
    final first = h.fix();
    expect(gps.shouldSend(first, h.now), true);
    gps.lastAccepted = first;
    gps.lastAttemptAt = h.now;
    h.now += 5000;
    expect(gps.shouldSend(h.fix(lat: 10.00001), h.now), false);
    expect(gps.shouldSend(h.fix(lat: 10.001), h.now), true);
    expect(gps.shouldSend(h.fix(accuracy: 101), h.now), false);
    expect(gps.shouldSend(h.fix(age: 9000), h.now), false);
    h.now += 25000;
    expect(gps.shouldSend(h.fix(), h.now), true);
    expect(gps.shouldSend(first, h.now), false);
  });
  test('persistent authentication restores pairing for current UID without auto starting GPS', () async {
    final h = Harness();
    addTearDown(h.close);
    h.api.state = 'in_progress';
    h.api.session = 'old';
    await h.settle();
    expect(h.controller.paired, true);
    expect(h.controller.activeTrip, isNotNull);
    expect(h.gps.starts, 0);
  });
  test('non-driver account authorization fails closed', () async {
    final h = Harness();
    addTearDown(h.close);
    h.api.authorized = false;
    await h.settle();
    expect(h.auth.uid, isNull);
    expect(h.controller.profile, isNull);
    expect(h.gps.active, false);
  });
  test(
    'pairing validates code and saves installation proof only to UID storage',
    () async {
      final h = Harness(paired: false);
      addTearDown(h.close);
      await h.settle();
      await h.controller.pair('https://example.test');
      expect(h.api.pairCalls, 0);
      await h.controller.pair('abcdEFGH1234_-xy');
      expect(h.api.pairCalls, 1);
      expect(h.controller.paired, true);
      expect(h.store.values.keys, ['driver-1']);
    },
  );
  test('consent and permission required before mobile trip start', () async {
    final h = Harness();
    addTearDown(h.close);
    await h.settle();
    await h.controller.startTrip('trip-1', consent: false);
    expect(h.api.operations, isEmpty);
    h.gps.ready = false;
    await h.controller.startTrip('trip-1', consent: true);
    expect(h.api.operations, isEmpty);
    expect(h.gps.starts, 0);
  });
  test(
    'mobile start, authorized telemetry, adaptive intervals and trip end',
    () async {
      final h = Harness();
      addTearDown(h.close);
      await h.settle();
      await h.controller.startTrip('trip-1', consent: true);
      await h.settle();
      expect(h.controller.sharing, true);
      expect(h.gps.active, true);
      h.gps.emit(h.fix());
      await h.settle();
      expect(h.api.samples.length, 1);
      expect(h.gps.renewals, 1);
      expect(h.api.samples.single['source'], 'phone_gps');
      expect(h.api.samples.single['sessionId'], 'session');
      h.now += 5000;
      h.gps.emit(h.fix());
      await h.settle();
      expect(h.api.samples.length, 1);
      h.now += 25000;
      h.gps.emit(h.fix());
      await h.settle();
      expect(h.api.samples.length, 2);
      await h.controller.endTrip('trip-1');
      expect(h.gps.active, false);
      expect(h.api.state, 'completed');
      expect(h.controller.sharing, false);
    },
  );
  test('hardware trip does not acquire phone GPS', () async {
    final h = Harness();
    addTearDown(h.close);
    h.api.mobile = false;
    await h.settle();
    await h.controller.startTrip('trip-1', consent: true);
    expect(h.api.state, 'in_progress');
    expect(h.gps.starts, 0);
  });
  test('emergency interruption retains active trip and resume is explicit/versioned', () async {
    final h = Harness();
    addTearDown(h.close);
    await h.settle();
    await h.controller.startTrip('trip-1', consent: true);
    await h.controller.interrupt('Emergency stop');
    expect(h.gps.active, false);
    expect(h.api.state, 'in_progress');
    expect(h.api.operations, ['start', 'emergency-stop']);
    await h.controller.startTrip('trip-1', consent: true, resume: true);
    expect(h.gps.active, true);
    expect(h.api.operations.last, 'resume');
  });
  test('permission loss immediately stops and reports interruption', () async {
    final h = Harness();
    addTearDown(h.close);
    await h.settle();
    await h.controller.startTrip('trip-1', consent: true);
    h.gps.permissionLost();
    await h.settle();
    expect(h.controller.sharing, false);
    expect(h.api.operations.last, 'emergency-stop');
    expect(h.api.state, 'in_progress');
  });
  test('temporary network failure retries only fresh samples, authorization denial stops', () async {
    final h = Harness();
    addTearDown(h.close);
    await h.settle();
    await h.controller.startTrip('trip-1', consent: true);
    h.api.telemetryError = const DriverFailure('offline');
    h.gps.emit(h.fix());
    await h.settle();
    expect(h.controller.sharing, true);
    final prior = h.api.samples.single['timestamp'];
    h.now += 10000;
    h.api.telemetryError = null;
    h.gps.emit(h.fix(age: 10000));
    await h.settle();
    expect(h.api.samples.length, 1);
    h.gps.emit(h.fix(lat: 10.001));
    await h.settle();
    expect(h.api.samples.last['timestamp'], isNot(prior));
    h.now += 5000;
    h.api.telemetryError = const DriverFailure('revoked', status: 403);
    h.gps.emit(h.fix(lat: 10.002));
    await h.settle();
    expect(h.gps.active, false);
    expect(h.controller.sharing, false);
  });
  test('expired lease returned from start never begins collection', () async {
    final h = Harness();
    addTearDown(h.close);
    await h.settle();
    h.api.leaseMs = 100;
    await h.controller.startTrip('trip-1', consent: true);
    expect(h.gps.starts, 0);
    expect(h.api.operations.last, 'emergency-stop');
  });
  test(
    'manual logout stops local and remote tracking, retains UID-scoped pairing',
    () async {
      final h = Harness();
      addTearDown(h.close);
      await h.settle();
      await h.controller.startTrip('trip-1', consent: true);
      await h.controller.logout();
      await h.settle();
      expect(h.auth.uid, isNull);
      expect(h.gps.active, false);
      expect(h.api.operations.last, 'emergency-stop');
      expect(h.store.values.containsKey('driver-1'), true);
      expect(h.controller.profile, isNull);
    },
  );
  test('HTTP client rejects redirects and does not replay a mutation on authorization failure', () async {
    final auth = FakeAuth('driver-1');
    addTearDown(auth.stream.close);
    int count = 0;
    final api = HttpDriverApi(
      auth,
      Uri.parse('http://127.0.0.1:4000/api/v1/'),
      client: MockClient((req) async {
        count++;
        expect(req.followRedirects, false);
        return http.Response('{}', 401);
      }),
    );
    await expectLater(
      api.trip('trip-1', 'start', {}),
      throwsA(isA<DriverFailure>()),
    );
    expect(count, 1);
  });
  testWidgets(
    'login validation, permanent light theme, and paired driver trip controls',
    (tester) async {
      final h = Harness(signedIn: false);
      await tester.pumpWidget(
        DriverApp(controller: h.controller, mapTiles: false),
      );
      expect(find.text('Sign in'), findsOneWidget);
      expect(find.text('Register'), findsNothing);
      expect(
        tester.widget<MaterialApp>(find.byType(MaterialApp)).themeMode,
        ThemeMode.light,
      );
      await tester.tap(find.text('Sign in'));
      await tester.pump();
      expect(find.text('Enter your email'), findsOneWidget);
      await tester.enterText(
        find.byType(TextFormField).at(0),
        'driver@example.test',
      );
      await tester.enterText(
        find.byType(TextFormField).at(1),
        'synthetic-password',
      );
      await tester.tap(find.text('Sign in'));
      await tester.pumpAndSettle();
      expect(find.text('Synthetic Bus'), findsOneWidget);
      expect(find.text('Start trip'), findsOneWidget);
      await tester.tap(find.text('Start trip'));
      await tester.pumpAndSettle();
      expect(find.text('Agree and continue'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(h.api.operations, isEmpty);
      await tester.pumpWidget(const SizedBox());
      await h.auth.stream.close();
      await h.gps.stream.close();
    },
  );
  testWidgets(
    'pairing UI offers manual code and QR without a public registration action',
    (tester) async {
      final h = Harness(paired: false);
      await tester.pumpWidget(
        DriverApp(controller: h.controller, mapTiles: false),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pair device'));
      await tester.pumpAndSettle();
      expect(find.text('Scan QR code'), findsOneWidget);
      expect(find.text('Temporary code'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'abcdEFGH1234_-xy');
      await tester.tap(find.text('Pair'));
      await tester.pumpAndSettle();
      expect(h.controller.paired, true);
      await tester.pumpWidget(const SizedBox());
      await h.auth.stream.close();
      await h.gps.stream.close();
    },
  );
}
