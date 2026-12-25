import 'dart:async';

import 'package:captain_campus/core/router/app_router.dart';
import 'package:captain_campus/core/theme/app_theme.dart';
import 'package:captain_campus/features/auth/data/auth_feedback.dart';
import 'package:captain_campus/features/auth/presentation/providers/auth_provider.dart';
import 'package:captain_campus/features/auth/presentation/screens/login_screen.dart';
import 'package:captain_campus/features/auth/presentation/screens/register_screen.dart';
import 'package:captain_campus/features/auth/presentation/screens/reset_password_dialog.dart';
import 'package:captain_campus/main.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

void main() {
  testWidgets('application remains light when the platform is dark',
      (tester) async {
    tester.binding.platformDispatcher.platformBrightnessTestValue =
        Brightness.dark;
    addTearDown(
        tester.binding.platformDispatcher.clearPlatformBrightnessTestValue);
    final router = GoRouter(routes: [
      GoRoute(
          path: '/',
          builder: (context, _) => Text(Theme.of(context).brightness.name)),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [appRouterProvider.overrideWithValue(router)],
      child: const CaptainCampusApp(),
    ));
    await tester.pumpAndSettle();
    expect(tester.widget<MaterialApp>(find.byType(MaterialApp)).themeMode,
        ThemeMode.light);
    expect(find.text('light'), findsOneWidget);
    expect(AppTheme.light.inputDecorationTheme.fillColor, Colors.white);
  });

  test('Firebase failures map to safe messages', () {
    const codes = {
      'invalid-email': 'Please enter a valid email address.',
      'wrong-password': 'The email address or password is incorrect.',
      'email-already-in-use': 'An account already exists for this email.',
      'weak-password': 'Choose a stronger password.',
      'user-disabled': 'This account has been disabled.',
      'network-request-failed': 'Check your internet connection and try again.',
      'too-many-requests': 'Too many attempts. Please wait and try again.',
    };
    for (final entry in codes.entries) {
      expect(
          studentAuthMessage(FirebaseAuthException(
              code: entry.key, message: 'internal detail')),
          entry.value);
    }
    expect(studentAuthMessage(StateError('internal detail')),
        isNot(contains('internal detail')));
    expect(validatePasswordConfirmation('different', 'password'),
        'Passwords do not match');
  });

  for (final entry in <String, Widget>{
    'Sign In': const LoginScreen(),
    'Create Account': const RegisterScreen()
  }.entries) {
    testWidgets(
        '${entry.key} remains scrollable with a keyboard on a narrow viewport',
        (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(236, 550);
      tester.view.viewInsets = const FakeViewPadding(bottom: 230);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(ProviderScope(
          child: MaterialApp(
        theme: AppTheme.light,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: const TextScaler.linear(1.25)),
          child: child!,
        ),
        home: entry.value,
      )));
      final submit = find.widgetWithText(ElevatedButton, entry.key);
      await tester.ensureVisible(submit);
      await tester.tap(submit);
      await tester.pumpAndSettle();
      expect(find.text('Please enter your email'), findsOneWidget);
      await tester.ensureVisible(submit);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
      'reset reuses a valid email, blocks repeats and hides account existence',
      (tester) async {
    final pending = Completer<void>();
    final attempts = <String>[];
    await tester.pumpWidget(ProviderScope(
      overrides: [
        passwordResetProvider.overrideWithValue((email) {
          attempts.add(email);
          return pending.future;
        })
      ],
      child: MaterialApp(theme: AppTheme.light, home: const LoginScreen()),
    ));
    await tester.enterText(
        find.byType(TextFormField).first, 'student@example.test');
    await tester.ensureVisible(find.text('Forgot Password?'));
    await tester.tap(find.text('Forgot Password?'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Send reset email'));
    await tester.pump();
    expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Sending…'))
            .onPressed,
        isNull);
    pending.completeError(FirebaseAuthException(code: 'user-not-found'));
    await tester.pumpAndSettle();
    expect(attempts, ['student@example.test']);
    expect(find.textContaining('If an account exists'), findsOneWidget);
  });

  testWidgets('reset validation and transient failure allow a retry',
      (tester) async {
    var calls = 0;
    await tester.pumpWidget(MaterialApp(
      home: ResetPasswordDialog(
          initialEmail: 'bad address',
          sendReset: (_) async {
            calls++;
            throw FirebaseAuthException(
                code: 'network-request-failed', message: 'internal detail');
          }),
    ));
    final submit = find.text('Send reset email');
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(calls, 0);
    expect(find.text('Please enter a valid email address'), findsOneWidget);
    await tester.enterText(find.byType(TextFormField), 'student@example.test');
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(calls, 1);
    expect(find.text('Check your internet connection and try again.'),
        findsOneWidget);
    expect(
        tester
            .widget<FilledButton>(
                find.widgetWithText(FilledButton, 'Send reset email'))
            .onPressed,
        isNotNull);
  });
}
