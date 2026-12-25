import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../network/api_client.dart';
import '../services/local_storage_service.dart';

const studentHome = '/home/dashboard';
const studentTabs = {
  studentHome,
  '/home/live-map',
  '/home/my-stops',
  '/home/notifications',
  '/home/profile',
};

final studentNavigationProvider = Provider<StudentNavigationStore>((ref) {
  return StudentNavigationStore(ref.read(localStorageServiceProvider));
});

final restoreDetailValidatorProvider =
    Provider<Future<bool> Function(String)>((ref) {
  return (path) async {
    final segments = Uri.parse(path).pathSegments;
    final (collection, idField) = switch (segments.first) {
      'bus' => ('buses', 'busId'),
      'route' || 'routes' => ('routes', 'routeId'),
      _ => ('stops', 'stopId'),
    };
    final id = segments.last;
    final Object? response;
    try {
      response = await ref
          .read(apiClientProvider)
          .get('/$collection/${Uri.encodeComponent(id)}')
          .timeout(const Duration(seconds: 3));
    } on ApiException catch (error) {
      if (error.statusCode == 404 || error.statusCode == 403) return false;
      rethrow;
    }
    final data = response is Map && response['success'] == true
        ? response['data']
        : null;
    return data is Map && data[idField] == id;
  };
});

class StudentNavigation {
  const StudentNavigation(this.tab, [this.history = const []]);
  final String tab;
  final List<String> history;

  static const localPages = {
    '/missed-bus',
    '/notification-preferences',
    '/routes',
  };

  static String? safeDetail(String? path) {
    if (localPages.contains(path)) return path;
    if (path != null &&
        RegExp(r'^/(bus|stop|routes)/[A-Za-z0-9_-]{1,256}$').hasMatch(path)) {
      return path;
    }
    return null;
  }
}

class StudentNavigationStore {
  StudentNavigationStore(this._storage);
  final LocalStorageService _storage;
  Future<void> _writes = Future.value();

  String _key(String uid) =>
      'student.navigation.v1.${Uri.encodeComponent(uid)}';

  Future<StudentNavigation> restore(
      String uid, Future<bool> Function(String) validate) async {
    try {
      await _writes;
      final raw = await _storage.getString(_key(uid));
      if (raw == null) return const StudentNavigation(studentHome);
      final data = jsonDecode(raw);
      if (data is! Map || !studentTabs.contains(data['tab'])) {
        return const StudentNavigation(studentHome);
      }
      final tab = data['tab'] as String;
      final saved = data['history'];
      // Read the single-detail record saved by older versions.
      final entries = saved is List ? saved : [data['detail']];
      final history = <String>[];
      for (final entry in entries) {
        final path =
            StudentNavigation.safeDetail(entry is String ? entry : null);
        if (path == null) break;
        if (!StudentNavigation.localPages.contains(path)) {
          try {
            if (!await validate(path)) break;
          } catch (_) {
            // Keep an allowlisted page while validation is temporarily offline.
            // The page still makes its normal authenticated data request.
          }
        }
        history.add(path);
      }
      return StudentNavigation(tab, history);
    } catch (_) {
      return const StudentNavigation(studentHome);
    }
  }

  Future<void> save(String uid, StudentNavigation navigation) =>
      _enqueue(() async {
        if (!studentTabs.contains(navigation.tab)) return;
        await _storage.saveString(
            _key(uid),
            jsonEncode({
              'tab': navigation.tab,
              'history': navigation.history
                  .takeWhile(
                      (path) => StudentNavigation.safeDetail(path) != null)
                  .toList(),
            }));
      });

  Future<void> saveTripDraft(String uid,
          {required String stopId, String? routeId}) =>
      _enqueue(() async {
        await _storage.saveString(
            '${_key(uid)}.trip',
            jsonEncode({
              'stop': _safeId(stopId),
              'route': _safeId(routeId),
            }));
      });

  Future<({String? stopId, String? routeId})> restoreTripDraft(
    String uid,
    Future<bool> Function(String) validate,
  ) async {
    Future<String?> checked(String kind, Object? value) async {
      final id = _safeId(value);
      if (id == null) return null;
      try {
        return await validate('/$kind/$id') ? id : null;
      } catch (_) {
        return null;
      }
    }

    try {
      await _writes;
      final raw = await _storage.getString('${_key(uid)}.trip');
      final data = raw == null ? null : jsonDecode(raw);
      if (data is Map) {
        final ids = await Future.wait(
            [checked('stop', data['stop']), checked('route', data['route'])]);
        return (stopId: ids[0], routeId: ids[1]);
      }
    } catch (_) {
      // An unavailable or corrupt draft does not block navigation.
    }
    return (stopId: null, routeId: null);
  }

  String? _safeId(Object? value) =>
      value is String && RegExp(r'^[A-Za-z0-9_-]{1,256}$').hasMatch(value)
          ? value
          : null;

  Future<void> clear(String uid) => _enqueue(() async {
        await _storage.remove(_key(uid));
        await _storage.remove('${_key(uid)}.trip');
      });

  Future<void> _enqueue(Future<void> Function() action) {
    return _writes = _writes.then((_) => action()).catchError((Object _) {});
  }
}
