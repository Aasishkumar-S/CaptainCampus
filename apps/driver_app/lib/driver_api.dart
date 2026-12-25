import 'dart:convert';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:uuid/uuid.dart';

typedef Json = Map<String, dynamic>;

class DriverFailure implements Exception {
  const DriverFailure(this.message, {this.status});
  final String message;
  final int? status;
  bool get denied => status == 401 || status == 403;
  @override
  String toString() => message;
}

abstract interface class DriverAuth {
  String? get uid;
  Stream<String?> get changes;
  Future<void> signIn(String email, String password);
  Future<void> signOut();
  Future<String?> token(bool refresh);
}

class FirebaseDriverAuth implements DriverAuth {
  FirebaseDriverAuth(this.auth);
  final FirebaseAuth auth;
  @override
  String? get uid => auth.currentUser?.uid;
  @override
  Stream<String?> get changes => auth.authStateChanges().map((u) => u?.uid);
  @override
  Future<void> signIn(String email, String password) async {
    try {
      await auth.signInWithEmailAndPassword(email: email, password: password);
    } on FirebaseAuthException catch (e) {
      throw DriverFailure(
        e.code == 'network-request-failed'
            ? 'Connection unavailable. Try again when online.'
            : 'Unable to sign in. Check your driver account or contact your administrator.',
      );
    }
  }

  @override
  Future<void> signOut() => auth.signOut();
  @override
  Future<String?> token(bool refresh) async {
    try {
      return await auth.currentUser?.getIdToken(refresh);
    } on FirebaseAuthException catch (e) {
      if ([
        'user-disabled',
        'user-token-expired',
        'invalid-user-token',
        'user-not-found',
      ].contains(e.code)) {
        throw const DriverFailure(
          'Your account authorization has ended.',
          status: 401,
        );
      }
      throw const DriverFailure('Authentication service unavailable.');
    }
  }
}

class Pairing {
  const Pairing(this.id, this.proof);
  final String id;
  final String proof;
  Json get body => {'installationId': id, 'installationProof': proof};
}

abstract interface class PairingStore {
  Future<Pairing?> read(String uid);
  Future<void> save(String uid, Pairing pairing);
  Future<void> remove(String uid);
}

class SecurePairingStore implements PairingStore {
  final storage = const FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );
  String key(String uid) => 'driver-pairing:$uid';
  @override
  Future<Pairing?> read(String uid) async {
    final raw = await storage.read(key: key(uid));
    if (raw == null) return null;
    final json = jsonDecode(raw) as Json;
    return Pairing(
      json['installationId'] as String,
      json['installationProof'] as String,
    );
  }

  @override
  Future<void> save(String uid, Pairing pairing) =>
      storage.write(key: key(uid), value: jsonEncode(pairing.body));
  @override
  Future<void> remove(String uid) => storage.delete(key: key(uid));
}

abstract interface class DriverApi {
  Future<Json> getMe();
  Future<Pairing> pair(String code);
  Future<Json> trip(String id, String action, Json body);
  Future<Json> telemetry(Json body);
  Future<Json> heartbeat(Json body);
}

class HttpDriverApi implements DriverApi {
  HttpDriverApi(this.auth, this.base, {http.Client? client})
    : client = client ?? http.Client();
  final DriverAuth auth;
  final Uri base;
  final http.Client client;

  Future<Json> request(String path, [Json? body]) async {
    final uid = auth.uid;
    if (uid == null) throw const DriverFailure('Sign in first.', status: 401);
    try {
      for (var attempt = 0; attempt < 2; attempt++) {
        final token = await auth
            .token(attempt == 1)
            .timeout(const Duration(seconds: 8));
        if (token == null || uid != auth.uid) {
          throw const DriverFailure('Session ended.', status: 401);
        }
        final request =
            http.Request(body == null ? 'GET' : 'POST', base.resolve(path))
              ..followRedirects = false
              ..headers['Authorization'] = 'Bearer $token'
              ..headers['Content-Type'] = 'application/json';
        if (body != null) request.body = jsonEncode(body);
        final response = await client
            .send(request)
            .then(http.Response.fromStream)
            .timeout(const Duration(seconds: 8));
        if (uid != auth.uid) {
          throw const DriverFailure('Session ended.', status: 401);
        }
        if (response.statusCode == 401 && attempt == 0 && body == null) {
          continue;
        }
        if (response.statusCode >= 200 && response.statusCode < 300) {
          return (jsonDecode(response.body) as Json)['data'] as Json;
        }
        throw DriverFailure(switch (response.statusCode) {
          401 || 403 => 'Authorization denied. Check your account, pairing or trip with your administrator.',
          400 => 'Invalid request. Check the code or GPS readiness.',
          409 => 'Trip or tracking state changed. Refresh before trying again.',
          429 => 'Too many requests. Wait briefly before trying again.',
          _ => 'Service unavailable. Refresh to check the current trip before retrying.',
        }, status: response.statusCode);
      }
    } on DriverFailure {
      rethrow;
    } catch (_) {
      throw const DriverFailure(
        'Connection unavailable. Refresh to check the current state.',
      );
    }
    throw const DriverFailure('Authorization ended.', status: 401);
  }

  @override
  Future<Json> getMe() => request('driver/me');
  @override
  Future<Pairing> pair(String code) async {
    final id = const Uuid().v4();
    final data = await request('driver/pair', {
      'code': code,
      'installationId': id,
    });
    if (data['installationId'] != id || data['installationProof'] is! String) {
      throw const DriverFailure(
        'Pairing could not be confirmed. Ask your administrator to revoke and re-pair.',
      );
    }
    return Pairing(id, data['installationProof'] as String);
  }

  @override
  Future<Json> trip(String id, String action, Json body) =>
      request('driver/trips/${Uri.encodeComponent(id)}/$action', body);
  @override
  Future<Json> telemetry(Json body) =>
      request('driver/telemetry/location', body);
  @override
  Future<Json> heartbeat(Json body) =>
      request('driver/telemetry/heartbeat', body);
}
