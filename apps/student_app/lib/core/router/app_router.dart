import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/auth/presentation/providers/auth_provider.dart';
import '../../features/buses/presentation/providers/bus_providers.dart';
import '../../features/navigation/presentation/providers/missed_bus_providers.dart';
import 'student_navigation.dart';
import '../../features/auth/presentation/screens/login_screen.dart';
import '../../features/auth/presentation/screens/onboarding_screen.dart';
import '../../features/auth/presentation/screens/register_screen.dart';
import '../../features/auth/presentation/screens/splash_screen.dart';
import '../../features/buses/presentation/screens/bus_detail_screen.dart';
import '../../features/home/presentation/screens/dashboard_screen.dart';
import '../../features/home/presentation/screens/campus_information_screen.dart';
import '../../features/home/presentation/screens/live_map_screen.dart';
import '../../features/home/presentation/screens/main_shell_screen.dart';
import '../../features/home/presentation/screens/my_stops_screen.dart';
import '../../features/home/presentation/screens/notifications_screen.dart';
import '../../features/home/presentation/screens/profile_screen.dart';
import '../../features/navigation/presentation/screens/missed_bus_screen.dart';
import '../../features/navigation/presentation/screens/walking_directions_screen.dart';
import '../../features/notifications/data/student_notifications.dart';
import '../../features/notifications/presentation/notification_preferences_screen.dart';
import '../../features/routes/presentation/route_directory_screen.dart';
import '../../features/stops/presentation/screens/stop_detail_screen.dart';

final rootNavigatorKey = GlobalKey<NavigatorState>();
final _shellNavigatorDashboardKey =
    GlobalKey<NavigatorState>(debugLabel: 'shellDashboard');
final _shellNavigatorLiveMapKey =
    GlobalKey<NavigatorState>(debugLabel: 'shellLiveMap');
final _shellNavigatorMyStopsKey =
    GlobalKey<NavigatorState>(debugLabel: 'shellMyStops');
final _shellNavigatorNotificationsKey =
    GlobalKey<NavigatorState>(debugLabel: 'shellNotifications');
final _shellNavigatorProfileKey =
    GlobalKey<NavigatorState>(debugLabel: 'shellProfile');

class _RouteRefresh extends ChangeNotifier {
  void refresh() => notifyListeners();
}

final appRouterProvider = Provider<GoRouter>((ref) {
  final refresh = _RouteRefresh();
  final storage = ref.read(studentNavigationProvider);
  String? uid;
  String? blockedUid;
  bool hydrated = false;
  bool restoring = false;
  int sessionGeneration = 0;
  StudentNavigation? restored;
  StudentNavigation? replaying;
  int scheduledIndex = -1;

  Future<void> updateSession(AsyncValue<User?> authState) async {
    if (!authState.hasValue || ref.read(registrationInProgressProvider)) {
      if (!hydrated) refresh.refresh();
      return;
    }
    final nextUid = authState.value?.uid;
    if (hydrated && nextUid == uid) return;
    final previousUid = uid;
    final generation = ++sessionGeneration;
    uid = nextUid;
    hydrated = true;
    restoring = nextUid != null;
    restored = null;
    replaying = null;
    scheduledIndex = -1;
    if (previousUid != null) {
      unawaited(storage.clear(previousUid));
      ref.invalidate(selectedStopProvider);
      ref.invalidate(liveLocationsStreamProvider);
      ref.invalidate(favoriteStopsProvider);
      ref.invalidate(etaProvider);
      ref.invalidate(missedBusRecommendationsProvider);
    }
    refresh.refresh();
    if (nextUid == null) return;
    final navigation = await storage.restore(
        nextUid, ref.read(restoreDetailValidatorProvider));
    if (generation != sessionGeneration) return;
    restored = navigation;
    restoring = false;
    refresh.refresh();
  }

  final router = GoRouter(
    navigatorKey: rootNavigatorKey,
    initialLocation: '/splash',
    refreshListenable: refresh,
    redirect: (context, state) {
      final path = state.uri.path;
      if (path == '/privacy') return null;
      final public =
          path == '/login' || path == '/register' || path == '/onboarding';
      if (!hydrated || restoring) return path == '/splash' ? null : '/splash';
      if (uid == null || uid == blockedUid) return public ? null : '/login';
      if (restored case final navigation? when path != navigation.tab) {
        return navigation.tab;
      }
      if (path == '/splash' || public) return restored?.tab ?? studentHome;
      return null;
    },
    routes: [
      GoRoute(
        path: '/privacy',
        builder: (context, state) =>
            const CampusInformationScreen(isPrivacy: true),
      ),
      GoRoute(
        path: '/support',
        builder: (context, state) =>
            const CampusInformationScreen(isPrivacy: false),
      ),
      GoRoute(
        path: '/splash',
        builder: (context, state) => Consumer(
          builder: (context, ref, _) {
            final failed = ref.watch(authStateProvider).hasError;
            return SplashScreen(
                onRetry:
                    failed ? () => ref.invalidate(authStateProvider) : null);
          },
        ),
      ),
      GoRoute(
        path: '/onboarding',
        builder: (context, state) => const OnboardingScreen(),
      ),
      GoRoute(
        path: '/login',
        builder: (context, state) => const LoginScreen(),
      ),
      GoRoute(
        path: '/register',
        builder: (context, state) => const RegisterScreen(),
      ),

      // Stateful shell route for bottom navigation
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) {
          return MainShellScreen(navigationShell: navigationShell);
        },
        branches: [
          StatefulShellBranch(
            navigatorKey: _shellNavigatorDashboardKey,
            routes: [
              GoRoute(
                path: '/home/dashboard',
                builder: (context, state) => const DashboardScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            navigatorKey: _shellNavigatorLiveMapKey,
            routes: [
              GoRoute(
                path: '/home/live-map',
                builder: (context, state) => LiveMapScreen(
                  busId: state.uri.queryParameters['bus'],
                  routeId: state.uri.queryParameters['route'],
                ),
              ),
            ],
          ),
          StatefulShellBranch(
            navigatorKey: _shellNavigatorMyStopsKey,
            routes: [
              GoRoute(
                path: '/home/my-stops',
                builder: (context, state) => const MyStopsScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            navigatorKey: _shellNavigatorNotificationsKey,
            routes: [
              GoRoute(
                path: '/home/notifications',
                builder: (context, state) {
                  final id = state.uri.queryParameters['item'];
                  return NotificationsScreen(
                    key: ValueKey(uid),
                    selectedId: id != null && notificationIdPattern.hasMatch(id)
                        ? id
                        : null,
                  );
                },
              ),
            ],
          ),
          StatefulShellBranch(
            navigatorKey: _shellNavigatorProfileKey,
            routes: [
              GoRoute(
                path: '/home/profile',
                builder: (context, state) => const ProfileScreen(),
              ),
            ],
          ),
        ],
      ),

      // Detail and feature routes
      GoRoute(
        path: '/bus/:busId',
        builder: (context, state) {
          final busId = state.pathParameters['busId'] ?? '';
          return BusDetailScreen(busId: busId);
        },
      ),
      GoRoute(
        path: '/stop/:stopId',
        builder: (context, state) {
          final stopId = state.pathParameters['stopId'] ?? '';
          return StopDetailScreen(stopId: stopId);
        },
      ),
      GoRoute(
        path: '/missed-bus',
        builder: (context, state) => const MissedBusScreen(),
      ),
      GoRoute(
        path: '/walking-directions',
        builder: (context, state) => WalkingDirectionsScreen(
          guidance: state.extra is BoardingGuidance
              ? state.extra as BoardingGuidance
              : null,
        ),
      ),
      GoRoute(
        path: '/routes',
        builder: (context, state) => const RouteDirectoryScreen(),
      ),
      GoRoute(
        path: '/notification-preferences',
        builder: (context, state) =>
            NotificationPreferencesScreen(key: ValueKey(uid)),
      ),
      GoRoute(
        path: '/routes/:routeId',
        builder: (context, state) =>
            RouteDetailScreen(routeId: state.pathParameters['routeId']!),
      ),
    ],
  );

  void recordLocation() {
    final owner = uid;
    if (owner == null || owner == blockedUid || restoring) return;
    final matches = router.routerDelegate.currentConfiguration;
    final tab = matches.uri.path;
    if (!studentTabs.contains(tab) || matches.isEmpty) return;
    if (restored case final pending?) {
      if (pending.tab != tab) return;
      restored = null;
      replaying = pending;
    }
    final history = matches.matches
        .whereType<ImperativeRouteMatch>()
        .map((match) => match.matches.uri.path)
        .toList();
    final replay = replaying;
    if (replay != null &&
        replay.tab == tab &&
        history.length < replay.history.length &&
        listEquals(history, replay.history.take(history.length).toList())) {
      final index = history.length;
      if (scheduledIndex == index) return;
      scheduledIndex = index;
      final generation = sessionGeneration;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (generation == sessionGeneration &&
            identical(replaying, replay) &&
            scheduledIndex == index &&
            router.routerDelegate.currentConfiguration == matches) {
          unawaited(router.push<void>(replay.history[index]));
        }
      });
      WidgetsBinding.instance.ensureVisualUpdate();
      return;
    }
    replaying = null;
    scheduledIndex = -1;
    unawaited(storage.save(owner, StudentNavigation(tab, history)));
  }

  router.routerDelegate.addListener(recordLocation);
  ref.listen(authStateProvider, (_, next) => unawaited(updateSession(next)));
  ref.listen(registrationInProgressProvider, (_, busy) {
    if (!busy) unawaited(updateSession(ref.read(authStateProvider)));
  });
  ref.listen(blockedRegistrationUidProvider, (_, next) {
    blockedUid = next;
    refresh.refresh();
  });
  ref.onDispose(() {
    sessionGeneration++;
    router.routerDelegate.removeListener(recordLocation);
    router.dispose();
    refresh.dispose();
  });
  // Defer hydration handling until the router can be read from the provider.
  unawaited(Future.microtask(() {
    if (sessionGeneration == 0) {
      return updateSession(ref.read(authStateProvider));
    }
  }));
  return router;
});
