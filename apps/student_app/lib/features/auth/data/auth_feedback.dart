import 'package:firebase_auth/firebase_auth.dart';

String? validateStudentEmail(String? value) {
  final email = value?.trim() ?? '';
  if (email.isEmpty) return 'Please enter your email';
  if (!RegExp(r'^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$').hasMatch(email)) {
    return 'Please enter a valid email address';
  }
  return null;
}

String? validatePasswordConfirmation(String? value, String password) {
  if (value == null || value.isEmpty) return 'Please confirm your password';
  return value == password ? null : 'Passwords do not match';
}

class StudentAuthFailure implements Exception {
  const StudentAuthFailure(this.message);
  final String message;

  @override
  String toString() => message;
}

String studentAuthMessage(Object error) {
  if (error is StudentAuthFailure) return error.message;
  return switch (error is FirebaseAuthException ? error.code : null) {
    'invalid-email' => 'Please enter a valid email address.',
    'invalid-credential' ||
    'wrong-password' ||
    'user-not-found' =>
      'The email address or password is incorrect.',
    'email-already-in-use' => 'An account already exists for this email.',
    'weak-password' => 'Choose a stronger password.',
    'user-disabled' => 'This account has been disabled.',
    'network-request-failed' => 'Check your internet connection and try again.',
    'too-many-requests' => 'Too many attempts. Please wait and try again.',
    _ => 'We could not complete the request. Please try again.',
  };
}
