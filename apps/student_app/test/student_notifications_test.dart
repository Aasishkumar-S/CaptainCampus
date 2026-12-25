import 'dart:async';
import 'dart:convert';

import 'package:captain_campus/core/network/api_client.dart';
import 'package:captain_campus/core/router/app_router.dart';
import 'package:captain_campus/core/services/local_storage_service.dart';
import 'package:captain_campus/features/auth/data/repositories/auth_repository.dart';
import 'package:captain_campus/features/auth/presentation/providers/auth_provider.dart';
import 'package:captain_campus/features/home/presentation/screens/notifications_screen.dart';
import 'package:captain_campus/features/notifications/data/push_registration.dart';
import 'package:captain_campus/features/notifications/data/student_notifications.dart';
import 'package:captain_campus/features/notifications/presentation/notification_lifecycle.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _User implements User {
  _User(this.uid);
  @override
  final String uid;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Auth implements AuthRepository {
  @override
  Future<String> getIdTokenForUser(String uid) async => 'fixture-$uid';

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

StudentNotificationsRepository _repository(
        Future<http.Response> Function(http.Request) handle) =>
    StudentNotificationsRepository(ApiClient(
      baseUrl: 'http://127.0.0.1:4000/api/v1',
      authRepository: _Auth(),
      client: MockClient((request) {
        expect(request.url.host, '127.0.0.1');
        return handle(request);
      }),
    ));

http.Response _success(Object data) =>
    http.Response(jsonEncode({'success': true, 'data': data}), 200);

Map<String, dynamic> _preferences({required bool consent}) => {
      'pushConsent': consent,
      'announcements': true,
      'busApproaching': true,
      'delays': true,
      'cancellations': true,
      'routeChanges': true,
      'campusArrivalMinutes': 5,
      'studentArrivalMinutes': 5,
    };

class _Push implements PushPlatform {
  AuthorizationStatus permission = AuthorizationStatus.authorized;
  String? token = 'synthetic-device-registration';
  int deleted = 0;
  int initialization = 0;
  String? coldStart;
  final foreground = StreamController<void>();
  final opened = StreamController<String?>();

  @override
  Future<String?> initialMessage() async => coldStart;
  @override
  Stream<void> get foregroundMessages => foreground.stream;
  @override
  Stream<void> get tokenChanges => const Stream.empty();
  @override
  Stream<String?> get openedMessages => opened.stream;

  @override
  Future<void> initialize() async {
    initialization++;
  }

  @override
  Future<AuthorizationStatus> status() async => permission;
  @override
  Future<AuthorizationStatus> requestPermission() async => permission;
  @override
  Future<String?> getToken() async => token;
  @override
  Future<void> deleteToken() async {
    deleted++;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test(
      'arrival push accepts only the opaque notification ID and ignores untrusted destinations',
      () {
    expect(
        notificationTapTarget({
          'type': 'bus_approaching',
          'notificationId': 'arrival-id',
          'busId': '../unsafe'
        }),
        'arrival:arrival-id');
    expect(
        notificationTapTarget({
          'type': 'bus_approaching',
          'notificationId': '../unsafe',
          'busId': 'other-bus'
        }),
        isNull);
    expect(notificationTapTarget({'announcementId': 'notice-a'}), 'notice-a');
  });

  testWidgets(
      'arrival notification resolves the current owner and routes to the authorized bus',
      (tester) async {
    final session = StreamController<User?>();
    final platform = _Push()..coldStart = 'arrival:owned-notice';
    final delayed = Completer<http.Response>();
    var marks = 0;
    final router = GoRouter(initialLocation: '/splash', routes: [
      for (final path in [
        '/splash',
        '/login',
        '/home/dashboard',
        '/home/notifications',
        '/home/live-map',
        '/routes/fixture-route'
      ])
        GoRoute(path: path, builder: (_, __) => const SizedBox.shrink()),
    ]);
    final container = ProviderContainer(overrides: [
      appRouterProvider.overrideWithValue(router),
      authStateProvider.overrideWith((ref) => session.stream),
      pushPlatformProvider.overrideWithValue(platform),
      pushRegistrationProvider.overrideWithValue(null),
      studentNotificationsRepositoryProvider
          .overrideWithValue(_repository((request) async {
        if (request.url.path.endsWith('/owned-notice/tracking')) {
          expect(request.headers['authorization'], 'Bearer fixture-first');
          return _success(
              {'busId': 'authorized-bus', 'routeId': 'authorized-route'});
        }
        if (request.url.path.endsWith('/delayed-notice/tracking')) {
          return delayed.future;
        }
        if (request.url.path.endsWith('/foreign-notice/tracking')) {
          return http.Response(
              '{"success":false,"error":{"message":"Unavailable"}}', 404);
        }
        if (request.method == 'PATCH') {
          marks++;
          return _success({'read': true});
        }
        return _success({'items': [], 'unreadCount': 0});
      })),
    ]);
    addTearDown(() async {
      container.dispose();
      router.dispose();
      await session.close();
      await platform.opened.close();
      await platform.foreground.close();
    });
    await tester.pumpWidget(UncontrolledProviderScope(
        container: container,
        child: NotificationLifecycle(
            child: MaterialApp.router(routerConfig: router))));
    await tester.pumpAndSettle();
    session.add(_User('first'));
    router.go('/home/dashboard');
    await tester.pumpAndSettle();
    Uri current() => router.routeInformationProvider.value.uri;
    expect(current().path, '/home/live-map');
    expect(current().queryParameters,
        {'bus': 'authorized-bus', 'route': 'authorized-route'});
    expect(marks, 1);
    router.go('/routes/fixture-route');
    await tester.pumpAndSettle();
    platform.opened.add('arrival:foreign-notice');
    await tester.pumpAndSettle();
    expect(current().path, '/home/notifications');
    expect(current().queryParameters['item'], 'foreign-notice');
    expect(marks, 1);
    platform.opened.add('arrival:delayed-notice');
    await tester.pump();
    await tester.pump();
    session.add(null);
    router.go('/login');
    await tester.pumpAndSettle();
    session.add(_User('second'));
    router.go('/home/dashboard');
    await tester.pumpAndSettle();
    delayed.complete(
        _success({'busId': 'old-account-bus', 'routeId': 'old-route'}));
    await tester.pumpAndSettle();
    expect(current().path, '/home/dashboard');
    expect(marks, 1);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('push registration keeps one operation queue across session changes',
      () async {
    final session = StreamController<User?>();
    final container = ProviderContainer(overrides: [
      authRepositoryProvider.overrideWithValue(_Auth()),
      authStateProvider.overrideWith((ref) => session.stream),
      pushPlatformProvider.overrideWithValue(_Push()),
    ]);
    addTearDown(() async {
      container.dispose();
      await session.close();
    });

    final listener = container.listen(apiClientProvider, (_, __) {});
    final registration = container.read(pushRegistrationProvider);
    expect(registration, isNotNull);
    session.add(_User('student'));
    await container.read(authStateProvider.future);
    expect(container.read(pushRegistrationProvider), same(registration));
    session.add(null);
    await container.pump();
    expect(container.read(pushRegistrationProvider), same(registration));
    listener.close();
  });

  testWidgets('push interactions refresh the inbox and respect session routing',
      (tester) async {
    final session = StreamController<User?>();
    final platform = _Push()..coldStart = 'cold-start-notice';
    var inboxLoads = 0;
    final router = GoRouter(initialLocation: '/splash', routes: [
      for (final path in [
        '/splash',
        '/login',
        '/home/dashboard',
        '/home/notifications'
      ])
        GoRoute(
            path: path,
            builder: (_, __) => Consumer(
                  builder: (_, ref, __) {
                    ref.watch(studentInboxProvider);
                    return const SizedBox.shrink();
                  },
                )),
    ]);
    final container = ProviderContainer(overrides: [
      appRouterProvider.overrideWithValue(router),
      authStateProvider.overrideWith((ref) => session.stream),
      pushPlatformProvider.overrideWithValue(platform),
      pushRegistrationProvider.overrideWithValue(null),
      studentNotificationsRepositoryProvider.overrideWithValue(
        _repository((_) async {
          inboxLoads++;
          return _success({'items': [], 'unreadCount': 0});
        }),
      ),
    ]);
    addTearDown(() async {
      container.dispose();
      router.dispose();
      await session.close();
      await platform.opened.close();
      await platform.foreground.close();
    });

    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: NotificationLifecycle(
          child: MaterialApp.router(routerConfig: router)),
    ));
    await tester.pumpAndSettle();
    session.add(_User('first'));
    router.go('/home/dashboard');
    await tester.pumpAndSettle();
    Uri current() => router.routeInformationProvider.value.uri;
    expect(current().queryParameters['item'], 'cold-start-notice');

    final loadsBeforeForeground = inboxLoads;
    platform.foreground.add(null);
    await tester.pumpAndSettle();
    expect(inboxLoads, greaterThan(loadsBeforeForeground));
    platform.opened.add('background-notice');
    await tester.pumpAndSettle();
    expect(current().queryParameters['item'], 'background-notice');
    platform.opened.add('../unsafe-route');
    await tester.pumpAndSettle();
    expect(current().path, '/home/notifications');
    expect(current().queryParameters, isEmpty);

    session.add(null);
    router.go('/login');
    await tester.pumpAndSettle();
    platform.opened.add('previous-account-notice');
    await tester.pumpAndSettle();
    session.add(_User('second'));
    router.go('/home/dashboard');
    await tester.pumpAndSettle();
    expect(current().toString(), '/home/dashboard');
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test(
      'notification requests are bound to the intended user and validate read identifiers',
      () async {
    final calls = <String>[];
    final repository = _repository((request) async {
      expect(request.headers['authorization'], 'Bearer fixture-student-a');
      calls.add('${request.method} ${request.url.pathSegments.last}');
      if (request.url.path.endsWith('notification-preferences')) {
        expect(jsonDecode(request.body), {'announcements': false});
        return _success(
            {..._preferences(consent: true), 'announcements': false});
      }
      return _success({'read': true});
    });
    await expectLater(repository.markRead('student-a', '../student-b'),
        throwsFormatException);
    await repository.markRead('student-a', 'registered-announcement');
    await repository.markAllRead('student-a');
    final saved =
        await repository.savePreferences('student-a', {'announcements': false});
    expect(saved.values['announcements'], isFalse);
    expect(saved.campusArrivalMinutes, 5);
    expect(saved.studentArrivalMinutes, 5);
    expect(calls, [
      'PATCH registered-announcement',
      'POST read-all',
      'PATCH notification-preferences'
    ]);
  });

  testWidgets(
      'inbox and alert badge update together and reset on account switch',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 640);
    addTearDown(tester.view.reset);
    final auth = StreamController<User?>();
    final read = <String, Set<String>>{'a': {}, 'b': {}};
    final titles = {
      'a': ['First campus notice', 'Second campus notice'],
      'b': ['Other student notice']
    };
    final repository = _repository((request) async {
      final uid = request.headers['authorization']!.split('-').last;
      final ids = read[uid]!;
      final messages = titles[uid]!;
      if (request.method == 'PATCH') ids.add(request.url.pathSegments.last);
      if (request.method == 'POST') {
        ids.addAll(List.generate(messages.length, (index) => 'notice-$index'));
      }
      return _success({
        'unreadCount': messages.length - ids.length,
        'items': [
          for (var i = 0; i < messages.length; i++)
            {
              'id': 'notice-$i',
              'title': messages[i],
              'message':
                  List.filled(15, 'A long authenticated notification message.')
                      .join(' '),
              'severity': 'critical',
              'isRead': ids.contains('notice-$i'),
              'routeNames': ['Campus route'],
              'stopNames': ['Verified stop'],
              'createdAt': '2026-12-12T12:00:00Z',
            },
        ],
      });
    });
    final container = ProviderContainer(overrides: [
      authStateProvider.overrideWith((ref) => auth.stream),
      studentNotificationsRepositoryProvider.overrideWithValue(repository),
    ]);
    addTearDown(() async {
      container.dispose();
      await auth.close();
    });
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
          home: Scaffold(
        appBar: AppBar(actions: const [
          UnreadAlertBadge(child: Icon(Icons.notifications))
        ]),
        body: const NotificationsScreen(selectedId: 'notice-0'),
      )),
    ));
    auth.add(_User('a'));
    await tester.pumpAndSettle();
    expect(find.text('2'), findsOneWidget);
    expect(find.text('First campus notice'), findsOneWidget);
    expect(tester.takeException(), isNull);
    final firstCard = find.ancestor(
        of: find.text('First campus notice'), matching: find.byType(Card));
    final firstRead =
        find.descendant(of: firstCard, matching: find.text('Mark as read'));
    await tester.ensureVisible(firstRead);
    await tester.pumpAndSettle();
    await tester.tap(firstRead);
    await tester.pumpAndSettle();
    expect(find.text('1'), findsOneWidget);
    await tester.tap(find.text('Mark all read'));
    await tester.pumpAndSettle();
    expect(find.byType(Badge), findsNothing);
    final markAll = tester
        .widget<TextButton>(find.widgetWithText(TextButton, 'Mark all read'));
    expect(markAll.onPressed, isNull);
    auth.add(_User('b'));
    await tester.pumpAndSettle();
    expect(find.text('Other student notice'), findsOneWidget);
    expect(find.text('First campus notice'), findsNothing);
    expect(find.text('1'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test(
      'push registration handles consent, rotation, logout and account switching',
      () async {
    final platform = _Push();
    var allowed = false;
    String? current = 'a';
    final registrations =
        <({String method, String uid, String installation})>[];
    final repository = _repository((request) async {
      final uid = request.headers['authorization']!.split('-').last;
      if (request.url.path.endsWith('notification-preferences')) {
        return _success(_preferences(consent: allowed));
      }
      registrations.add((
        method: request.method,
        uid: uid,
        installation: request.url.pathSegments.last
      ));
      return _success({'registered': request.method == 'POST'});
    });
    final push = PushRegistration(
        platform, repository, LocalStorageService(), () => current);
    await push.sync('a');
    expect(registrations, isEmpty);
    allowed = true;
    platform.permission = AuthorizationStatus.denied;
    await push.sync('a');
    expect(registrations, isEmpty);
    platform.permission = AuthorizationStatus.authorized;
    await push.sync('a');
    platform.token = 'synthetic-rotated-device-registration';
    await push.sync('a');
    expect(registrations[0].installation, registrations[1].installation);
    await push.prepareLogout('a');
    expect(registrations.last.method, 'DELETE');
    expect(platform.deleted, 1);
    current = 'b';
    push.sessionChanged('b');
    await push.sync('b');
    expect(registrations.last.uid, 'b');
    expect(registrations.last.installation,
        isNot(registrations.first.installation));
    expect(platform.initialization, 1);
  });
}
