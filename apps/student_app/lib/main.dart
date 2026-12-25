import 'package:flutter/material.dart';
import 'staging.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_database/firebase_database.dart';
import 'core/constants/app_constants.dart';
import 'core/router/app_router.dart';
import 'core/theme/app_theme.dart';
import 'features/auth/data/repositories/auth_repository.dart';
import 'features/auth/presentation/providers/auth_provider.dart';
import 'features/notifications/data/push_registration.dart';
import 'features/notifications/presentation/notification_lifecycle.dart';
import 'features/routes/data/transit_catalog.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();

  await configureStage();
  if (!staging && AppConstants.useFcmTest) {
    if (AppConstants.useLocalEmulators) {
      throw StateError(
          'The FCM test build requires its dedicated Firebase project.');
    }
    final firebase = await Firebase.initializeApp();
    if (firebase.options.projectId != AppConstants.fcmTestProject) {
      throw StateError(
          'The FCM test build has the wrong Firebase configuration.');
    }
  } else if (!staging && AppConstants.useLocalEmulators) {
    await Firebase.initializeApp(
        options: const FirebaseOptions(
      projectId: 'demo-captain-campus',
      apiKey: 'demo-api-key',
      appId: '1:1234567890:android:abc123',
      messagingSenderId: '1234567890',
      databaseURL: 'https://demo-captain-campus-default-rtdb.firebaseio.com',
    ));
    // USB-connected devices reach the host through Android's own loopback.
    const automaticHostMapping = !AppConstants.useAdbReverse;
    await FirebaseAuth.instance.useAuthEmulator(
      '127.0.0.1',
      9099,
      automaticHostMapping: automaticHostMapping,
    );
    FirebaseFirestore.instance.useFirestoreEmulator(
      '127.0.0.1',
      8080,
      automaticHostMapping: automaticHostMapping,
    );
    FirebaseDatabase.instance.useDatabaseEmulator(
      '127.0.0.1',
      9000,
      automaticHostMapping: automaticHostMapping,
    );
  } else if (!staging) {
    await Firebase.initializeApp();
  }

  runApp(ProviderScope(overrides: [
    beforeStudentSignOutProvider.overrideWith((ref) => (uid) async {
          await ref.read(pushRegistrationProvider)?.prepareLogout(uid);
        }),
  ], child: const NotificationLifecycle(child: CaptainCampusApp())));
}

class CaptainCampusApp extends ConsumerStatefulWidget {
  const CaptainCampusApp({super.key});

  @override
  ConsumerState<CaptainCampusApp> createState() => _CaptainCampusAppState();
}

class _CaptainCampusAppState extends ConsumerState<CaptainCampusApp> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        ref.read(authRepositoryProvider).verifyResumedSession();
        ref.invalidate(transitSettingsProvider);
        ref.invalidate(boardingStopsProvider);
      },
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final router = ref.watch(appRouterProvider);
    return MaterialApp.router(
      title: 'Captain Campus',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light,
      themeMode: ThemeMode.light,
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: AppTheme.systemBars,
        child: child ?? const SizedBox.shrink(),
      ),
      routerConfig: router,
    );
  }
}
