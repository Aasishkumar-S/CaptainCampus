import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'staging.dart';
import 'driver_api.dart';
import 'driver_controller.dart';
import 'gps_tracking.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Only an isolated debug configuration is approved in this batch.
  if (!kDebugMode) {
    throw StateError('Driver release configuration is not approved.');
  }
  const adb = bool.fromEnvironment('CAPTAIN_CAMPUS_ADB_REVERSE');
  await configureStage();
  if (!staging) {
  await Firebase.initializeApp(
    options: const FirebaseOptions(
      projectId: 'demo-captain-campus',
      apiKey: 'demo-api-key',
      appId: '1:1234567890:android:dd1234',
      messagingSenderId: '1234567890',
    ),
  );
  await FirebaseAuth.instance.useAuthEmulator(
    '127.0.0.1',
    9099,
    automaticHostMapping: !adb,
  );
  }
  final auth = FirebaseDriverAuth(FirebaseAuth.instance);
  final api = HttpDriverApi(
    auth,
    staging ? Uri.parse('$stagingApi/') : Uri.parse('http://${adb ? '127.0.0.1' : '10.0.2.2'}:4000/api/v1/'),
  );
  runApp(
    DriverApp(
      mapTiles: !staging,
      controller: DriverController(
        auth,
        api,
        SecurePairingStore(),
        AndroidLocationPort(),
      ),
    ),
  );
}

class DriverApp extends StatefulWidget {
  const DriverApp({super.key, required this.controller, this.mapTiles = true});
  final DriverController controller;
  final bool mapTiles;
  @override
  State<DriverApp> createState() => _DriverAppState();
}

class _DriverAppState extends State<DriverApp> {
  late final AppLifecycleListener lifecycle;
  @override
  void initState() {
    super.initState();
    lifecycle = AppLifecycleListener(
      onStateChange: (state) =>
          widget.controller.setVisible(state == AppLifecycleState.resumed),
    );
  }

  @override
  void dispose() {
    lifecycle.dispose();
    widget.controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Captain Campus Driver',
    debugShowCheckedModeBanner: false,
    themeMode: ThemeMode.light,
    theme: ThemeData(
      useMaterial3: true,
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff1565c0)),
      scaffoldBackgroundColor: const Color(0xfff8faff),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(minimumSize: const Size(48, 52)),
      ),
    ),
    home: ListenableBuilder(
      listenable: widget.controller,
      builder: (context, _) {
        final c = widget.controller;
        if (c.uid == null) return LoginScreen(controller: c);
        return DriverHome(
          controller: c,
          mapTiles: widget.mapTiles,
          key: ValueKey(c.uid),
        );
      },
    ),
  );
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.controller});
  final DriverController controller;
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final email = TextEditingController();
  final password = TextEditingController();
  final form = GlobalKey<FormState>();
  @override
  void dispose() {
    email.dispose();
    password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Form(
                key: form,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Icon(
                      Icons.directions_bus_filled,
                      color: Color(0xff1565c0),
                      size: 64,
                    ),
                    const SizedBox(height: 16),
                    Text(
                      'Captain Campus Driver',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.headlineMedium,
                    ),
                    const Text(
                      'Sign in with your administrator-created driver account.',
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 24),
                    TextFormField(
                      controller: email,
                      keyboardType: TextInputType.emailAddress,
                      autofillHints: const [AutofillHints.email],
                      decoration: const InputDecoration(
                        labelText: 'Email',
                        border: OutlineInputBorder(),
                      ),
                      validator: (v) => v == null || !v.contains('@')
                          ? 'Enter your email'
                          : null,
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: password,
                      obscureText: true,
                      enableSuggestions: false,
                      autocorrect: false,
                      autofillHints: const [AutofillHints.password],
                      decoration: const InputDecoration(
                        labelText: 'Password',
                        border: OutlineInputBorder(),
                      ),
                      validator: (v) =>
                          v == null || v.isEmpty ? 'Enter your password' : null,
                    ),
                    const SizedBox(height: 16),
                    if (c.message != null) MessageBox(c.message!),
                    FilledButton(
                      onPressed: c.busy
                          ? null
                          : () async {
                              if (form.currentState!.validate()) {
                                await c.signIn(email.text, password.text);
                                if (mounted) password.clear();
                              }
                            },
                      child: Text(c.busy ? 'Signing inâ€¦' : 'Sign in'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class MessageBox extends StatelessWidget {
  const MessageBox(this.message, {super.key});
  final String message;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: Card(
      color: Theme.of(context).colorScheme.errorContainer,
      child: Padding(padding: const EdgeInsets.all(12), child: Text(message)),
    ),
  );
}

class DriverHome extends StatefulWidget {
  const DriverHome({
    super.key,
    required this.controller,
    required this.mapTiles,
  });
  final DriverController controller;
  final bool mapTiles;
  @override
  State<DriverHome> createState() => _DriverHomeState();
}

class _DriverHomeState extends State<DriverHome> {
  int tab = 0;
  DriverController get c => widget.controller;
  Future<bool> confirm(String title, String body, String action) async =>
      await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(title),
          content: Text(body),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(action),
            ),
          ],
        ),
      ) ??
      false;
  Future<void> start(Json trip, {bool resume = false}) async {
    final consent = await confirm(
      resume ? 'Resume GPS sharing?' : 'Start trip?',
      c.mobile
          ? 'Only while safely parked, confirm that Captain Campus may share this busâ€™s precise location during this trip. A visible Android notification will remain active. You can stop sharing at any time.'
          : 'Confirm that you are ready to begin the assigned trip.',
      c.mobile ? 'Agree and continue' : 'Start trip',
    );
    if (consent && mounted) {
      await c.startTrip(
        trip['tripId'] as String,
        consent: consent,
        resume: resume,
      );
    }
  }

  Future<void> pairing() async {
    final code = await showDialog<String>(
      context: context,
      builder: (_) => const PairingDialog(),
    );
    if (code != null && mounted) await c.pair(code);
  }

  @override
  Widget build(BuildContext context) {
    final profile = c.profile;
    final active = c.activeTrip;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Captain Campus Driver'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: c.busy ? null : c.refresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 740),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (c.loading) const LinearProgressIndicator(),
                if (c.message != null) MessageBox(c.message!),
                if (profile == null) ...[
                  const Text('Driver account verification'),
                  const SizedBox(height: 12),
                  const Text(
                    'Connect to verify your driver account and assigned trips.',
                  ),
                  FilledButton(
                    onPressed: c.busy ? null : c.refresh,
                    child: const Text('Retry'),
                  ),
                  OutlinedButton(
                    onPressed: c.busy ? null : c.logout,
                    child: const Text('Sign out'),
                  ),
                ] else ...[
                  if (c.busy) const LinearProgressIndicator(),
                  Card(
                    child: ListTile(
                      leading: Icon(
                        c.connected ? Icons.cloud_done : Icons.cloud_off,
                      ),
                      title: Text(
                        c.connected ? 'Connected' : 'Connection unavailable',
                      ),
                      subtitle: Text(
                        c.nativeTracking
                            ? c.lastUpdate == null ||
                                      c.now() - c.lastUpdate! > 45000
                                  ? 'GPS active: waiting for a reliable location fix'
                                  : 'GPS sharing active â€¢ keep your phone safely mounted'
                            : c.sharing
                            ? 'Starting visible GPS serviceâ€¦'
                            : 'Phone GPS sharing stopped',
                      ),
                    ),
                  ),
                  if (c.sharing)
                    FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: Theme.of(context).colorScheme.error,
                      ),
                      onPressed: () => c.interrupt('Emergency stop requested.'),
                      child: const Text('Emergency stop GPS'),
                    ),
                  if (!c.paired)
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            const Text('Pair this device'),
                            Text(
                              profile['paired'] == true
                                  ? 'Another installation is paired. Ask your administrator to revoke it first.'
                                  : 'Ask your administrator for a five-minute pairing code.',
                            ),
                            if (profile['paired'] != true)
                              FilledButton(
                                onPressed: c.busy || !c.connected
                                    ? null
                                    : pairing,
                                child: const Text('Pair device'),
                              ),
                          ],
                        ),
                      ),
                    ),
                  if (tab == 0) ...[
                    Text(
                      'Assigned bus',
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                    Card(
                      child: ListTile(
                        leading: const Icon(Icons.directions_bus),
                        title: Text(
                          c.bus?['busNumber']?.toString() ?? 'No assigned bus',
                        ),
                        subtitle: Text(switch (c.bus?['trackingSource']) {
                          'mobile_gps' => 'Mobile GPS tracker',
                          'esp32' || 'legacy' => 'Hardware tracker',
                          _ => 'Tracking not configured',
                        }),
                      ),
                    ),
                    if (active != null) ...[
                      Text(
                        'Active trip',
                        style: Theme.of(context).textTheme.titleLarge,
                      ),
                      TripCard(trip: active),
                      if (c.mobile && !c.sharing) ...[
                        const Text(
                          'Location sharing interrupted or stopped. Resume only when parked.',
                        ),
                        if (c.profile?['interruption'] != null)
                          const Text(
                            'The server recorded a tracking interruption.',
                          ),
                        FilledButton(
                          onPressed: c.busy || !c.paired || !c.connected
                              ? null
                              : () => start(active, resume: true),
                          child: const Text('Resume GPS sharing'),
                        ),
                      ],
                      OutlinedButton(
                        onPressed: c.busy || !c.paired
                            ? null
                            : () async {
                                if (await confirm(
                                  'End trip?',
                                  'This stops location sharing and completes the trip.',
                                  'End trip',
                                )) {
                                  await c.endTrip(active['tripId'] as String);
                                }
                              },
                        child: const Text('End trip'),
                      ),
                    ],
                    Text(
                      'Scheduled trips',
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                    if (!c.trips.any(
                      (t) => ['scheduled', 'delayed'].contains(t['status']),
                    ))
                      const Text('No scheduled trips.'),
                    for (final trip in c.trips.where(
                      (t) => ['scheduled', 'delayed'].contains(t['status']),
                    ))
                      Card(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            TripCard(trip: trip),
                            Padding(
                              padding: const EdgeInsets.all(12),
                              child: FilledButton(
                                onPressed:
                                    active != null ||
                                        c.busy ||
                                        !c.paired ||
                                        !c.connected
                                    ? null
                                    : () => start(trip),
                                child: const Text('Start trip'),
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                  if (tab == 1) ...[
                    Text(
                      'Live location',
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                    Text(
                      c.lastFix == null
                          ? 'Waiting for an authorized, accurate GPS fix.'
                          : 'GPS accuracy: ${c.lastFix!.accuracy.round()} m',
                    ),
                    Text(
                      c.lastUpdate == null
                          ? 'No accepted location update yet'
                          : 'Last accepted update: ${DateTime.fromMillisecondsSinceEpoch(c.lastUpdate!).toLocal()}',
                    ),
                    if (c.lastFix != null && c.sharing)
                      SizedBox(
                        height: 350,
                        child: DriverMap(
                          fix: c.lastFix!,
                          tiles: widget.mapTiles,
                        ),
                      ),
                    if (!c.sharing) const Text('GPS collection is inactive.'),
                  ],
                  if (tab == 2) ...[
                    Text(
                      'Trip history',
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                    if (!c.trips.any(
                      (t) => ['completed', 'cancelled'].contains(t['status']),
                    ))
                      const Text(
                        'No completed or cancelled trips on the assigned bus.',
                      ),
                    for (final trip in c.trips.where(
                      (t) => ['completed', 'cancelled'].contains(t['status']),
                    ))
                      TripCard(trip: trip),
                  ],
                  if (tab == 3) ...[
                    Text(
                      profile['name']?.toString() ?? 'Driver',
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                    ListTile(
                      title: const Text('Driver account'),
                      subtitle: Text(
                        c.connected ? 'Verified' : 'Verification unavailable',
                      ),
                    ),
                    ListTile(
                      title: const Text('Device'),
                      subtitle: Text(c.paired ? 'Paired' : 'Not paired'),
                    ),
                    OutlinedButton(
                      onPressed: c.busy
                          ? null
                          : () async {
                              if (await confirm(
                                'Sign out?',
                                'Location sharing stops immediately. Sign in again to access trips.',
                                'Sign out',
                              )) {
                                await c.logout();
                              }
                            },
                      child: const Text('Sign out'),
                    ),
                  ],
                ],
              ],
            ),
          ),
        ),
      ),
      bottomNavigationBar: profile == null
          ? null
          : NavigationBar(
              selectedIndex: tab,
              onDestinationSelected: (value) => setState(() => tab = value),
              destinations: const [
                NavigationDestination(
                  icon: Icon(Icons.directions_bus),
                  label: 'Trips',
                ),
                NavigationDestination(
                  icon: Icon(Icons.map_outlined),
                  label: 'Map',
                ),
                NavigationDestination(
                  icon: Icon(Icons.history),
                  label: 'History',
                ),
                NavigationDestination(
                  icon: Icon(Icons.person_outline),
                  label: 'Profile',
                ),
              ],
            ),
    );
  }
}

class TripCard extends StatelessWidget {
  const TripCard({super.key, required this.trip});
  final Json trip;
  @override
  Widget build(BuildContext context) => ListTile(
    title: Text(
      (trip['routeName'] ??
              trip['tripName'] ??
              (trip['routeId'] != null
                  ? "Route ${trip['routeId']}"
                  : 'Assigned trip'))
          .toString(),
    ),
    subtitle: Text(
      [
        trip['status'],
        trip['scheduledStart'] ?? trip['scheduledDeparture'],
        trip['scheduledEnd'],
        trip['actualEnd'],
      ].whereType<String>().join(' â€¢ '),
    ),
    leading: const Icon(Icons.route),
  );
}

class DriverMap extends StatefulWidget {
  const DriverMap({super.key, required this.fix, required this.tiles});
  final GpsFix fix;
  final bool tiles;
  @override
  State<DriverMap> createState() => _DriverMapState();
}

class _DriverMapState extends State<DriverMap> {
  final map = MapController();
  LatLng get point => LatLng(widget.fix.latitude, widget.fix.longitude);
  @override
  void didUpdateWidget(DriverMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.fix != oldWidget.fix) map.move(point, map.camera.zoom);
  }

  @override
  void dispose() {
    map.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FlutterMap(
    mapController: map,
    options: MapOptions(initialCenter: point, initialZoom: 16),
    children: [
      if (widget.tiles)
        TileLayer(
          urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
          userAgentPackageName: 'com.captaincampus.driver',
        ),
      CircleLayer(
        circles: [
          CircleMarker(
            point: point,
            radius: widget.fix.accuracy,
            useRadiusInMeter: true,
            color: const Color(0x331565c0),
            borderColor: const Color(0xff1565c0),
            borderStrokeWidth: 2,
          ),
        ],
      ),
      MarkerLayer(
        markers: [
          Marker(
            point: point,
            width: 44,
            height: 44,
            child: const Icon(
              Icons.directions_bus,
              color: Color(0xff1565c0),
              size: 36,
            ),
          ),
        ],
      ),
      const SimpleAttributionWidget(
        source: Text('Â© OpenStreetMap contributors'),
      ),
    ],
  );
}

class PairingDialog extends StatefulWidget {
  const PairingDialog({super.key});
  @override
  State<PairingDialog> createState() => _PairingDialogState();
}

class _PairingDialogState extends State<PairingDialog> {
  final code = TextEditingController();
  @override
  void dispose() {
    code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Pair device'),
    content: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(
            controller: code,
            autocorrect: false,
            enableSuggestions: false,
            decoration: const InputDecoration(labelText: 'Temporary code'),
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.qr_code_scanner),
            onPressed: () async {
              final scanned = await Navigator.of(context).push<String>(
                MaterialPageRoute(builder: (_) => const PairingScanner()),
              );
              if (scanned != null && mounted) code.text = scanned;
            },
            label: const Text('Scan QR code'),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: () => Navigator.pop(context, code.text),
        child: const Text('Pair'),
      ),
    ],
  );
}

class PairingScanner extends StatefulWidget {
  const PairingScanner({super.key});
  @override
  State<PairingScanner> createState() => _PairingScannerState();
}

class _PairingScannerState extends State<PairingScanner> {
  bool done = false;
  final scanner = MobileScannerController(
    formats: const [BarcodeFormat.qrCode],
  );
  @override
  void dispose() {
    scanner.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Scan pairing QR')),
    body: MobileScanner(
      controller: scanner,
      onDetect: (capture) {
        if (done) return;
        for (final barcode in capture.barcodes) {
          final value = barcode.rawValue;
          if (value != null && RegExp(r'^[A-Za-z0-9_-]{16}$').hasMatch(value)) {
            done = true;
            Navigator.pop(context, value);
            return;
          }
        }
      },
      errorBuilder: (context, error) => const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text(
            'Camera unavailable. Return and enter the temporary code manually.',
          ),
        ),
      ),
    ),
  );
}
