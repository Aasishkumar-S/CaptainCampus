import '../../staging.dart';

class AppConstants {
  AppConstants._();

  static const String appName = 'Captain Campus';
  static const bool useLocalEmulators =
      bool.fromEnvironment('CAPTAIN_CAMPUS_EMULATORS');
  static const bool useAdbReverse =
      bool.fromEnvironment('CAPTAIN_CAMPUS_ADB_REVERSE');
  static const bool useFcmTest =
      bool.fromEnvironment('CAPTAIN_CAMPUS_FCM_TEST');
  static const fcmTestProject = 'captain-campus-fcm-test';
  static const String apiBaseUrl = staging ? stagingApi : useFcmTest
      ? 'http://127.0.0.1:4020/api/v1'
      : useLocalEmulators
          ? 'http://127.0.0.1:4000/api/v1'
          : 'https://captain-campus-api.onrender.com/api/v1';
  // Notification channel
  static const String notificationChannelId = 'captain_campus_notifications';
  static const String notificationChannelName = 'Captain Campus Alerts';

  // Demo mode
}
