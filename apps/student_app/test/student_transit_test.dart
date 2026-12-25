import 'dart:async';
import 'dart:convert';

import 'package:captain_campus/core/network/api_client.dart';
import 'package:captain_campus/core/services/local_storage_service.dart';
import 'package:captain_campus/features/auth/data/repositories/auth_repository.dart';
import 'package:captain_campus/features/auth/presentation/providers/auth_provider.dart';
import 'package:captain_campus/features/buses/data/models/live_location_model.dart';
import 'package:captain_campus/features/buses/presentation/providers/bus_providers.dart';
import 'package:captain_campus/features/home/presentation/screens/live_map_screen.dart';
import 'package:captain_campus/features/navigation/presentation/screens/missed_bus_screen.dart';
import 'package:captain_campus/features/routes/data/models/route_model.dart';
import 'package:captain_campus/features/routes/data/repositories/route_repository.dart';
import 'package:captain_campus/features/routes/presentation/route_directory_screen.dart';
import 'package:captain_campus/features/stops/data/models/stop_model.dart';
import 'package:captain_campus/features/stops/data/repositories/stop_repository.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _SyntheticAuth implements AuthRepository {
  String? uid;

  @override
  Future<String?> getIdToken() async => 'synthetic-test-token';
  @override
  Future<String> getIdTokenForUser(String uid) async {
    if (this.uid != uid) throw StateError('Student session changed');
    return 'synthetic-test-token';
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Student implements User {
  @override
  String get uid => 'student-fixture';

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

ApiClient fixtureClient(Future<http.Response> Function(http.Request) handle) =>
    ApiClient(
        baseUrl: 'http://127.0.0.1:4000/api/v1',
        authRepository: _SyntheticAuth(),
        client: MockClient((request) {
          expect(request.url.host, '127.0.0.1');
          return handle(request);
        }));

http.Response response(Object data) =>
    http.Response(jsonEncode({'success': true, 'data': data}), 200);

void main() {
  test('transit catalogs reload after sign-in without signed-out requests',
      () async {
    final auth = _SyntheticAuth();
    final session = StreamController<User?>();
    final requests = <String>[];
    final container = ProviderContainer(overrides: [
      authRepositoryProvider.overrideWithValue(auth),
      authStateProvider.overrideWith((ref) => session.stream),
    ]);
    addTearDown(() async {
      container.dispose();
      await session.close();
    });

    await http.runWithClient(() async {
      container.listen(activeRoutesProvider, (_, __) {});
      container.listen(activeStopsProvider, (_, __) {});
      container.listen(busesListProvider, (_, __) {});

      Future<void> changeSession(User? user) async {
        final settled = Completer<void>();
        final listener = container.listen(authStateProvider, (_, next) {
          if (next is AsyncData<User?> && next.value == user) {
            settled.complete();
          }
        });
        auth.uid = user?.uid;
        session.add(user);
        await settled.future;
        listener.close();
      }

      Future<void> loadCatalogs() async {
        expect(await container.read(activeRoutesProvider.future), isEmpty);
        expect(await container.read(activeStopsProvider.future), isEmpty);
        expect(await container.read(busesListProvider.future), isEmpty);
      }

      final student = _Student();
      await changeSession(student);
      await loadCatalogs();
      final signedInClient = container.read(apiClientProvider);
      await changeSession(null);
      await expectLater(
          container.read(activeRoutesProvider.future),
          throwsA(
              isA<ApiException>().having((e) => e.statusCode, 'status', 401)));
      await expectLater(signedInClient.get('/routes'), throwsStateError);
      expect(requests, unorderedEquals(['/routes', '/stops', '/buses']));

      requests.clear();
      await container.read(apiClientProvider).getCampusSupport();
      await changeSession(student);
      await loadCatalogs();
      expect(
          requests,
          unorderedEquals(
              ['/settings/support', '/routes', '/stops', '/buses']));
    },
        () => MockClient((request) async {
              final endpoint = request.url.path.replaceFirst('/api/v1', '');
              if (endpoint == '/settings/support') {
                expect(request.headers.containsKey('authorization'), isFalse);
              } else {
                expect(auth.uid, isNotNull);
                expect(request.headers.containsKey('authorization'), isTrue);
              }
              requests.add(endpoint);
              return response([]);
            }));
  });

  test(
      'route summary and detail use backend IDs and preserve sequence metadata',
      () async {
    final repository =
        RouteRepository(apiClient: fixtureClient((request) async {
      if (request.url.path == '/api/v1/routes') {
        return response([
          {
            'routeId': 'isolated-route',
            'routeCode': 'T01',
            'routeName': 'Synthetic route',
            'status': 'active',
            'stopCount': 2
          },
        ]);
      }
      expect(request.url.path, '/api/v1/routes/isolated-route');
      return response({
        'routeId': 'isolated-route',
        'routeCode': 'T01',
        'routeName': 'Synthetic route',
        'stopSequence': [
          {
            'stopId': 'destination',
            'sequence': 2,
            'scheduledOffset': 12,
            'isPickup': false,
            'isDropoff': true
          },
          {
            'stopId': 'origin',
            'sequence': 1,
            'scheduledOffset': 0,
            'isPickup': true
          },
        ],
      });
    }));
    final list = await repository.getRoutes();
    expect(list.single.stopCount, 2);
    final detail = await repository.getRouteById(list.single.routeId);
    expect(detail.stops.map((stop) => stop.stopId), ['origin', 'destination']);
    expect(detail.stops.last.isDropoff, isTrue);
    expect(detail.stops.last.isPickup, isFalse);
    expect(detail.stops.last.scheduledOffset, 12);
  });

  test('ETA sends actual identifiers, preserves null and exposes HTTP failure',
      () async {
    var calls = 0;
    final repository = StopRepository(
        storageService: LocalStorageService(),
        apiClient: fixtureClient((request) async {
          expect(request.url.queryParameters,
              {'routeId': 'route-from-db', 'stopId': 'stop-from-db'});
          if (++calls == 2) {
            return http.Response(
                jsonEncode({
                  'success': false,
                  'error': {
                    'code': 'STOP_NOT_ON_ROUTE',
                    'message': 'Not on this route'
                  },
                }),
                400);
          }
          return response([
            {
              'etaMinutes': null,
              'isStale': true,
              'isSimulated': true,
              'busId': 'bus-from-db'
            }
          ]);
        }));
    final result = await repository.getEtasForStop(
        stopId: 'stop-from-db', routeId: 'route-from-db');
    expect(result.single.etaMinutes, isNull);
    expect(result.single.displayEta, contains('stale'));
    expect(result.single.displayEta, startsWith('Simulated'));
    await expectLater(
        repository.getEtasForStop(
            stopId: 'stop-from-db', routeId: 'route-from-db'),
        throwsA(isA<ApiException>()
            .having((error) => error.code, 'code', 'STOP_NOT_ON_ROUTE')));
  });

  test('favorites persist only for their owner', () async {
    SharedPreferences.setMockInitialValues({});
    StopRepository repository() => StopRepository(
        storageService: LocalStorageService(),
        apiClient: fixtureClient(
            (_) async => throw StateError('No network expected')));
    expect(await repository().toggleFavoriteStop('student-a', 'stop-from-db'),
        ['stop-from-db']);
    expect(await repository().getFavoriteStopIds('student-b'), isEmpty);
    expect(
        await repository().getFavoriteStopIds('student-a'), ['stop-from-db']);
    expect(await repository().toggleFavoriteStop('student-a', 'stop-from-db'),
        isEmpty);
  });

  test(
      'map geometry requires complete ordered stops and tracking preserves bus ID',
      () {
    const route = RouteModel(
        routeId: 'route-from-db',
        routeNumber: 'T01',
        routeName: 'Synthetic line',
        stops: [
          RouteStopReference(stopId: 'last', sequence: 2),
          RouteStopReference(stopId: 'first', sequence: 1),
        ]);
    const first = StopModel(
        stopId: 'first', stopName: 'First stop', latitude: 10, longitude: 78);
    const last = StopModel(
        stopId: 'last', stopName: 'Last stop', latitude: 10.01, longitude: 78);
    expect(routePoints(route, [last, first]).map((point) => point.latitude),
        [10, 10.01]);
    expect(routePoints(route, [first]), isEmpty);
    expect(Uri.parse(busTrackingPath('bus-from-db')).queryParameters['bus'],
        'bus-from-db');
    expect(() => LiveLocationModel.fromJson(const {'longitude': 78}),
        throwsFormatException);
  });

  testWidgets('route directory searches actual summaries and wraps long names',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(236, 600);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(overrides: [
      activeRoutesProvider.overrideWith((ref) async => const [
            RouteSummaryModel('route-from-db', 'T01',
                'A route with a long verified campus name', 4, 'active'),
          ]),
    ], child: const MaterialApp(home: RouteDirectoryScreen())));
    await tester.pumpAndSettle();
    expect(find.textContaining('T01'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'missing');
    await tester.pumpAndSettle();
    expect(find.text('No routes match your search.'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
