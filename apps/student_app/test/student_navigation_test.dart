import 'dart:async';

import 'package:captain_campus/core/router/app_router.dart';
import 'package:captain_campus/core/router/shell_back_handler.dart';
import 'package:captain_campus/core/router/student_navigation.dart';
import 'package:captain_campus/core/services/local_storage_service.dart';
import 'package:captain_campus/core/theme/app_theme.dart';
import 'package:captain_campus/features/auth/presentation/providers/auth_provider.dart';
import 'package:captain_campus/features/buses/presentation/providers/bus_providers.dart';
import 'package:captain_campus/features/buses/data/models/bus_model.dart';
import 'package:captain_campus/features/notifications/data/student_notifications.dart';
import 'package:captain_campus/features/routes/data/models/route_model.dart';
import 'package:captain_campus/features/routes/data/transit_catalog.dart';
import 'package:captain_campus/main.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Student implements User {
  _Student(this.uid);
  @override
  final String uid;
  @override
  String get displayName =>
      'A student with a very long name for a narrow dashboard';
  @override
  String get email => 'student@example.test';
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('restoration verifies record IDs and clears only the signed-out user',
      () async {
    final store = StudentNavigationStore(LocalStorageService());
    await store.save(
        'first', const StudentNavigation('/home/live-map', ['/bus/real-42']));
    await store.save(
        'second', const StudentNavigation('/home/my-stops', ['/stop/stale']));
    await store.saveTripDraft('first',
        stopId: 'valid-stop', routeId: 'valid-route');
    final draft = await store.restoreTripDraft(
        'first', (path) async => path == '/route/valid-route');
    expect(draft, (stopId: null, routeId: 'valid-route'));
    expect(await store.restoreTripDraft('second', (_) async => true),
        (stopId: null, routeId: null));
    final first =
        await store.restore('first', (path) async => path == '/bus/real-42');
    expect(first.history, ['/bus/real-42']);
    final second = await store.restore('second', (_) async => false);
    expect(second.tab, '/home/my-stops');
    expect(second.history, isEmpty);
    await store.clear('first');
    expect(await store.restoreTripDraft('first', (_) async => true),
        (stopId: null, routeId: null));
    expect((await store.restore('first', (_) async => true)).tab, studentHome);
    expect((await store.restore('second', (_) async => true)).tab,
        '/home/my-stops');
    expect(
        StudentNavigation.safeDetail('/bus/invalid?token=forbidden'), isNull);
  });

  test('double Back is valid only inside the Home exit window', () {
    final exit = HomeExitWindow();
    final now = DateTime(2026);
    expect(exit.press(now), isFalse);
    expect(exit.press(now.add(const Duration(milliseconds: 2001))), isFalse);
    expect(exit.press(now.add(const Duration(milliseconds: 3000))), isTrue);
    expect(exit.press(now), isFalse);
    exit.reset();
    expect(exit.press(now.add(const Duration(seconds: 1))), isFalse);
  });

  testWidgets(
      'stable router protects pages, preserves nested Back and clears previous user state',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(236, 720);
    addTearDown(tester.view.reset);
    final auth = StreamController<User?>();
    final store = StudentNavigationStore(LocalStorageService());
    final container = ProviderContainer(overrides: [
      authStateProvider.overrideWith((ref) => auth.stream),
      userProfileProvider.overrideWith((ref) async => null),
      studentNavigationProvider.overrideWithValue(store),
      restoreDetailValidatorProvider
          .overrideWithValue((path) async => path == '/bus/bus-fixture'),
      activeStopsProvider.overrideWith((ref) async => []),
      activeRoutesProvider.overrideWith((ref) async => []),
      busesListProvider.overrideWith((ref) async => []),
      busDetailsProvider('bus-fixture').overrideWith((ref) async =>
          const BusModel(busId: 'bus-fixture', busNumber: 'Fixture shuttle')),
      liveLocationsStreamProvider.overrideWith((ref) => Stream.value({})),
      studentInboxProvider
          .overrideWith((ref) => const AsyncData(StudentInbox([], 0))),
    ]);
    addTearDown(() async {
      container.dispose();
      await auth.close();
    });
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: const CaptainCampusApp(),
    ));
    final router = container.read(appRouterProvider);
    router.go('/home/notifications');
    await tester.pump();
    expect(find.text('Captain Campus'), findsOneWidget);
    auth.add(null);
    await tester.pumpAndSettle();
    expect(find.byType(TextFormField), findsNWidgets(2));
    auth.add(_Student('first'));
    await tester.pumpAndSettle();
    expect(
        find.textContaining('A student with a very long name'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.scrollUntilVisible(find.text('Missed Bus?'), 125,
        scrollable: find.byType(Scrollable).first);
    expect(tester.takeException(), isNull);
    unawaited(router.push<void>('/bus/bus-fixture'));
    await tester.pumpAndSettle();
    expect(router.canPop(), isTrue);
    auth.add(_Student('first'));
    await tester.pumpAndSettle();
    expect(identical(router, container.read(appRouterProvider)), isTrue);
    expect(router.canPop(), isTrue);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(router.routerDelegate.currentConfiguration.uri.path, studentHome);
    router.go('/home/notifications');
    await tester.pumpAndSettle();
    expect(router.routerDelegate.currentConfiguration.uri.path,
        '/home/notifications');
    await store.save('second',
        const StudentNavigation('/home/profile', ['/bus/bus-fixture']));
    auth.add(_Student('second'));
    await tester.pumpAndSettle();
    expect(
        router.routerDelegate.currentConfiguration.uri.path, '/home/profile');
    expect(find.text('Bus Details'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(
        router.routerDelegate.currentConfiguration.uri.path, '/home/profile');
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(router.routerDelegate.currentConfiguration.uri.path, studentHome);
    expect((await store.restore('first', (_) async => true)).tab, studentHome);
    auth.add(null);
    await tester.pumpAndSettle();
    expect(router.routerDelegate.currentConfiguration.uri.path, '/login');
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('old snapshots and unavailable route history restore safely', () async {
    final storage = LocalStorageService();
    final store = StudentNavigationStore(storage);
    await storage.saveString('student.navigation.v1.old',
        '{"tab":"/home/dashboard","detail":"/stop/legacy"}');
    expect((await store.restore('old', (_) async => true)).history,
        ['/stop/legacy']);
    await store.save(
        'current',
        const StudentNavigation(
            studentHome, ['/routes', '/routes/route-fixture', '/stop/next']));
    final missing = await store.restore(
        'current', (path) async => path != '/routes/route-fixture');
    expect(missing.history, ['/routes']);
    final offline = await store.restore(
        'current', (_) async => throw TimeoutException('offline'));
    expect(offline.history, ['/routes', '/routes/route-fixture', '/stop/next']);
    expect((await store.restore('other', (_) async => true)).history, isEmpty);
  });

  testWidgets('cold start restores the selected route and both Back steps',
      (tester) async {
    final initial = StreamController<User?>();
    final before = StudentNavigationStore(LocalStorageService());
    ProviderContainer mountSession(
            Stream<User?> auth, StudentNavigationStore store) =>
        ProviderContainer(overrides: [
          authStateProvider.overrideWith((ref) => auth),
          userProfileProvider.overrideWith((ref) async => null),
          studentNavigationProvider.overrideWithValue(store),
          restoreDetailValidatorProvider.overrideWithValue(
              (path) async => path == '/routes/route-fixture'),
          activeStopsProvider.overrideWith((ref) async => []),
          activeRoutesProvider.overrideWith((ref) async => []),
          busesListProvider.overrideWith((ref) async => []),
          studentTripsProvider('route-fixture').overrideWith((ref) async => []),
          routeDetailsProvider('route-fixture').overrideWith((ref) async =>
              const RouteModel(
                  routeId: 'route-fixture',
                  routeNumber: 'T1',
                  routeName: 'Restored route')),
          studentInboxProvider
              .overrideWith((ref) => const AsyncData(StudentInbox([], 0))),
        ]);
    Future<void> mount(ProviderContainer container) =>
        tester.pumpWidget(UncontrolledProviderScope(
            container: container, child: const CaptainCampusApp()));
    final first = mountSession(initial.stream, before);
    await mount(first);
    initial.add(_Student('continuity'));
    await tester.pumpAndSettle();
    final router = first.read(appRouterProvider);
    unawaited(router.push<void>('/routes'));
    await tester.pumpAndSettle();
    unawaited(router.push<void>('/routes/route-fixture'));
    await tester.pumpAndSettle();
    initial.add(_Student('continuity'));
    await tester.pumpAndSettle();
    expect(find.text('T1 · Restored route'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    first.dispose();
    unawaited(initial.close());

    final restarted = mountSession(Stream.value(_Student('continuity')),
        StudentNavigationStore(LocalStorageService()));
    addTearDown(restarted.dispose);
    await mount(restarted);
    await tester.pumpAndSettle();
    expect(find.text('T1 · Restored route'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('All Routes'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('KRCT Campus Shuttles'), findsOneWidget);
    expect(find.text('Press back again to exit Captain Campus.'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('root Back returns other tabs Home before offering exit',
      (tester) async {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    var exits = 0;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'SystemNavigator.pop') exits++;
      return null;
    });
    addTearDown(() =>
        messenger.setMockMethodCallHandler(SystemChannels.platform, null));
    final home = ValueNotifier(false);
    addTearDown(home.dispose);
    await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light,
        home: ValueListenableBuilder(
          valueListenable: home,
          builder: (context, isHome, _) => ShellBackHandler(
            isHome: isHome,
            goHome: () => home.value = true,
            child: Scaffold(body: Text(isHome ? 'Home' : 'Other tab')),
          ),
        )));
    await tester.binding.handlePopRoute();
    await tester.pump();
    expect(find.text('Home'), findsOneWidget);
    expect(exits, 0);
    await tester.binding.handlePopRoute();
    await tester.pump(const Duration(milliseconds: 300));
    expect(
        find.text('Press back again to exit Captain Campus.'), findsOneWidget);
    expect(exits, 0);
    await tester.binding.handlePopRoute();
    await tester.pump();
    expect(exits, 1);
  });
}
