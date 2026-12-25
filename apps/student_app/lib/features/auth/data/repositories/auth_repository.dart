import 'package:cloud_firestore/cloud_firestore.dart';
import '../../../../staging.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/user_model.dart';

final authRepositoryProvider = Provider<AuthRepository>((ref) {
  return AuthRepository(
    firebaseAuth: FirebaseAuth.instance,
    firestore: FirebaseFirestore.instance,
  );
});

class AuthRepository {
  final FirebaseAuth _firebaseAuth;
  final FirebaseFirestore _firestore;

  AuthRepository({
    FirebaseAuth? firebaseAuth,
    FirebaseFirestore? firestore,
  })  : _firebaseAuth = firebaseAuth ?? FirebaseAuth.instance,
        _firestore = firestore ?? FirebaseFirestore.instance;

  User? get currentUser => _firebaseAuth.currentUser;

  Stream<User?> get authStateChanges => _firebaseAuth.authStateChanges();

  Future<void> sendPasswordReset(String email) =>
      _firebaseAuth.sendPasswordResetEmail(email: email);

  Future<void> verifyResumedSession() async {
    final user = _firebaseAuth.currentUser;
    if (user == null) return;
    try {
      await user.getIdToken(true);
    } on FirebaseAuthException catch (error) {
      const invalid = {
        'user-disabled',
        'user-not-found',
        'user-token-expired',
        'invalid-user-token',
      };
      if (invalid.contains(error.code) &&
          _firebaseAuth.currentUser?.uid == user.uid) {
        await _firebaseAuth.signOut();
      }
      // A network failure does not invalidate the Firebase session.
    }
  }

  Future<String?> getIdToken() async {
    return await _firebaseAuth.currentUser?.getIdToken();
  }

  Future<String> getIdTokenForUser(String uid) async {
    final user = currentUser;
    if (user?.uid != uid) throw StateError('Student session changed');
    final token = await user!.getIdToken();
    if (token == null || currentUser?.uid != uid) {
      throw StateError('Student session changed');
    }
    return token;
  }

  Future<UserCredential> signInWithEmailPassword(
    String email,
    String password,
  ) async {
    return await _firebaseAuth.signInWithEmailAndPassword(
      email: email.trim(),
      password: password,
    );
  }

  Future<UserCredential> signUpWithEmailPassword(
    String email,
    String password,
  ) async {
    if (staging) throw StateError('Staging accounts must be provisioned by an administrator.');
    return await _firebaseAuth.createUserWithEmailAndPassword(
      email: email.trim(),
      password: password,
    );
  }

  Future<void> signOut() async {
    await _firebaseAuth.signOut();
  }

  Future<void> createUserProfile({
    required String uid,
    required String name,
    required String email,
    String? studentId,
  }) async {
    final userModel = UserModel(
      userId: uid,
      email: email,
      name: name,
      role: 'student',
      studentId: studentId,
      createdAt: DateTime.now(),
      updatedAt: DateTime.now(),
    );

    await _firestore.collection('users').doc(uid).set(
      {...userModel.toJson(), 'status': 'active'},
      SetOptions(merge: true),
    );
  }

  Future<UserModel?> getUserProfile(String uid) async {
    try {
      final doc = await _firestore.collection('users').doc(uid).get();
      if (doc.exists && doc.data() != null) {
        return UserModel.fromJson(doc.data()!);
      }
    } catch (_) {
      // Return null or propagate if needed
    }
    return null;
  }
}
