import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../data/models/user_model.dart';
import '../../data/repositories/auth_repository.dart';
import '../../data/auth_feedback.dart';

final passwordResetProvider = Provider<Future<void> Function(String)>((ref) {
  return (email) => ref.read(authRepositoryProvider).sendPasswordReset(email);
});
final registrationInProgressProvider = StateProvider<bool>((ref) => false);
final blockedRegistrationUidProvider = StateProvider<String?>((ref) => null);
final beforeStudentSignOutProvider =
    Provider<Future<void> Function(String)>((ref) => (uid) async {});

// Stream of Firebase User auth state
final authStateProvider = StreamProvider<User?>((ref) {
  final authRepo = ref.watch(authRepositoryProvider);
  return authRepo.authStateChanges;
});

// Profile fetched from Firestore for the currently logged in user
final userProfileProvider = FutureProvider<UserModel?>((ref) async {
  final authState = ref.watch(authStateProvider);
  final user = authState.value;
  if (user == null) return null;

  final authRepo = ref.watch(authRepositoryProvider);
  return await authRepo.getUserProfile(user.uid);
});

// Auth Controller managing sign-in, registration, sign-out actions and async state
final authControllerProvider =
    StateNotifierProvider<AuthController, AsyncValue<void>>((ref) {
  final authRepo = ref.watch(authRepositoryProvider);
  return AuthController(authRepo, ref);
});

class AuthController extends StateNotifier<AsyncValue<void>> {
  final AuthRepository _authRepository;
  final Ref _ref;

  AuthController(this._authRepository, this._ref)
      : super(const AsyncValue.data(null));

  Future<bool> signIn(String email, String password) async {
    if (state.isLoading) return false;
    state = const AsyncValue.loading();
    try {
      await _authRepository.signInWithEmailPassword(email, password);
      state = const AsyncValue.data(null);
      _ref.invalidate(userProfileProvider);
      return true;
    } catch (error) {
      state = AsyncValue.error(
          StudentAuthFailure(studentAuthMessage(error)), StackTrace.empty);
      return false;
    }
  }

  Future<bool> signUp({
    required String email,
    required String password,
    required String name,
    String? studentId,
  }) async {
    if (state.isLoading) return false;
    state = const AsyncValue.loading();
    _ref.read(registrationInProgressProvider.notifier).state = true;
    String? createdUid;
    try {
      final credential =
          await _authRepository.signUpWithEmailPassword(email, password);
      final uid = credential.user?.uid;
      createdUid = uid;
      if (uid != null) {
        await _authRepository.createUserProfile(
          uid: uid,
          name: name,
          email: email,
          studentId: studentId,
        );
      }
      state = const AsyncValue.data(null);
      _ref.invalidate(userProfileProvider);
      return true;
    } catch (error) {
      if (createdUid != null &&
          _authRepository.currentUser?.uid == createdUid) {
        _ref.read(blockedRegistrationUidProvider.notifier).state = createdUid;
        try {
          await _authRepository.signOut();
        } catch (_) {
          // The router also keeps incomplete registrations out of protected pages.
        }
      }
      state = AsyncValue.error(
        StudentAuthFailure(createdUid == null
            ? studentAuthMessage(error)
            : 'Your account was created, but your profile could not be saved. Please contact support.'),
        StackTrace.empty,
      );
      return false;
    } finally {
      _ref.read(registrationInProgressProvider.notifier).state = false;
    }
  }

  Future<bool> signOut() async {
    if (state.isLoading) return false;
    state = const AsyncValue.loading();
    try {
      final uid = _authRepository.currentUser?.uid;
      if (uid != null) {
        try {
          await _ref.read(beforeStudentSignOutProvider)(uid);
        } catch (_) {
          // Push cleanup must not prevent the student from ending their session.
        }
      }
      await _authRepository.signOut();
      state = const AsyncValue.data(null);
      _ref.invalidate(userProfileProvider);
      return true;
    } catch (error) {
      state = AsyncValue.error(
          StudentAuthFailure(studentAuthMessage(error)), StackTrace.empty);
      return false;
    }
  }
}
