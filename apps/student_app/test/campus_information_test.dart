import 'package:captain_campus/features/home/presentation/screens/campus_information_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
      'campus information validates external policy URLs and configured contacts',
      () {
    final rejected = CampusSupport.fromJson({
      'privacyUrl': 'https://test:fixture@example.test',
      'email': 'unavailable',
      'phone': 'no number',
    });
    expect(rejected.policy, isNull);
    expect(rejected.email, isNull);
    expect(rejected.phone, isNull);
    final valid = CampusSupport.fromJson({
      'privacyUrl': 'https://example.test/policy',
      'email': 'support@example.test',
      'phone': '+91 1234567890',
    });
    expect(valid.policy?.scheme, 'https');
    expect(valid.email, 'support@example.test');
    expect(valid.phone, '+91 1234567890');
  });

  testWidgets(
      'provisional privacy and unavailable support fit a narrow viewport',
      (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(236, 600);
    addTearDown(tester.view.reset);
    Widget screen(bool privacy) => ProviderScope(
          overrides: [
            campusSupportProvider
                .overrideWith((ref) async => const CampusSupport())
          ],
          child: MaterialApp(home: CampusInformationScreen(isPrivacy: privacy)),
        );
    await tester.pumpWidget(screen(true));
    await tester.pumpAndSettle();
    expect(find.text('Provisional information for institutional review.'),
        findsOneWidget);
    final location = find.text('Bus telemetry and your location');
    await tester.scrollUntilVisible(location, 160);
    expect(location, findsOneWidget);
    await tester.pumpWidget(screen(false));
    await tester.pumpAndSettle();
    expect(find.text('Official college support contacts are unavailable.'),
        findsOneWidget);
    expect(find.textContaining('@'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
