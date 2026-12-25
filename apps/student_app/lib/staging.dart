import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show appFlavor;

const staging = String.fromEnvironment('CAPTAIN_CAMPUS_ENV') == 'staging';
const stagingProject = 'captain-campus-staging';
const stagingApi = 'https://captain-campus-staging-api.onrender.com/api/v1';
const stagingDatabase =
    'https://captain-campus-staging-default-rtdb.asia-southeast1.firebasedatabase.app';

void validateStage({
  required String environment,
  required String? flavor,
  required bool debug,
  required String project,
  required String api,
  required String database,
  required String sender,
  required String app,
  required String clientKey,
  required bool local,
}) {
  if (flavor != 'staging' && environment == '' && project == '' &&
      api == '' && database == '' && sender == '' && app == '' && clientKey == '') {
    return;
  }
  if (flavor != 'staging' || environment != 'staging' || !debug || local ||
      project != stagingProject || api != stagingApi || database != stagingDatabase ||
      !RegExp(r'^\d{6,20}$').hasMatch(sender) ||
      !app.startsWith('1:$sender:android:') ||
      !RegExp(r'^1:\d+:android:[a-f0-9]{12,64}$').hasMatch(app) ||
      !RegExp(r'^[\w-]{30,64}$').hasMatch(clientKey)) {
    throw StateError('Staging identity mismatch.');
  }
}

const stagingOptions = FirebaseOptions(
  projectId: String.fromEnvironment('PILOT_PROJECT'),
  databaseURL: String.fromEnvironment('PILOT_DATABASE_URL'),
  appId: String.fromEnvironment('PILOT_ANDROID_APP_ID'),
  apiKey: String.fromEnvironment('PILOT_CLIENT_KEY'),
  messagingSenderId: String.fromEnvironment('PILOT_PROJECT_NUMBER'),
);

Future<void> configureStage() async {
  validateStage(
    environment: const String.fromEnvironment('CAPTAIN_CAMPUS_ENV'),
    flavor: appFlavor,
    debug: kDebugMode,
    project: stagingOptions.projectId,
    api: const String.fromEnvironment('PILOT_API_BASE'),
    database: stagingOptions.databaseURL!,
    sender: stagingOptions.messagingSenderId,
    app: stagingOptions.appId,
    clientKey: stagingOptions.apiKey,
    local: const bool.fromEnvironment('CAPTAIN_CAMPUS_EMULATORS') ||
        const bool.fromEnvironment('CAPTAIN_CAMPUS_ADB_REVERSE') ||
        const bool.fromEnvironment('CAPTAIN_CAMPUS_FCM_TEST'),
  );
  if (!staging) return;
  void check(FirebaseOptions options) {
    if (options.projectId != stagingProject ||
        options.databaseURL != stagingDatabase ||
        options.appId != stagingOptions.appId ||
        options.messagingSenderId != stagingOptions.messagingSenderId ||
        options.apiKey != stagingOptions.apiKey) {
      throw StateError('Unexpected Firebase registration.');
    }
  }

  for (final existing in Firebase.apps) {
    check(existing.options);
  }
  check((await Firebase.initializeApp(options: stagingOptions)).options);
}
