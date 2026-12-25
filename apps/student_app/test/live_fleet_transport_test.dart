import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:captain_campus/core/network/api_client.dart';
import 'package:captain_campus/features/auth/data/repositories/auth_repository.dart';
import 'package:captain_campus/features/buses/data/repositories/live_fleet_subscription.dart';
import 'package:flutter_test/flutter_test.dart';

class _UnusedAuth implements AuthRepository {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Viewer extends ApiClient {
  _Viewer(String url) : super(baseUrl: url, authRepository: _UnusedAuth());
  bool signedIn = true;
  int refreshes = 0;
  int restCalls = 0;
  @override
  bool get viewerSessionActive => signedIn;
  @override
  Future<String> viewerToken({bool forceRefresh = false}) async {
    if (forceRefresh) refreshes++;
    return refreshes > 0 ? 'synthetic-refreshed' : 'synthetic-initial';
  }

  @override
  Future<dynamic> get(String path,
      {Map<String, String>? queryParameters,
      Map<String, String>? headers}) async {
    restCalls++;
    return {'success': true, 'data': <String, dynamic>{}};
  }
}

void main() {
  test(
      'Dart Socket.IO transports deltas, refreshes on disconnect and disposes on session change',
      () async {
    final process = await Process.start(
        'node', ['../../tests/student-live-socket-fixture.cjs']);
    StreamSubscription<FleetLocations>? subscription;
    try {
      final port = await process.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .first
          .timeout(const Duration(seconds: 10));
      final viewer = _Viewer('http://127.0.0.1:$port/api/v1');
      final changed = Completer<void>();
      final renewed = Completer<void>();
      subscription = watchFleetLocations(viewer).listen((locations) {
        if (locations['bus-a']?.latitude == 10.5 && !changed.isCompleted) {
          changed.complete();
        }
        if (locations.containsKey('bus-b') &&
            !locations.containsKey('bus-a') &&
            !renewed.isCompleted) {
          renewed.complete();
        }
      });
      await changed.future.timeout(const Duration(seconds: 8));
      await renewed.future.timeout(const Duration(seconds: 15));
      expect(viewer.refreshes, 1);
      expect(viewer.restCalls, 1);
      viewer.signedIn = false;
      await subscription.cancel();
      subscription = null;
    } finally {
      await subscription?.cancel();
      process.kill();
      await process.exitCode.timeout(const Duration(seconds: 5));
    }
  });
}
