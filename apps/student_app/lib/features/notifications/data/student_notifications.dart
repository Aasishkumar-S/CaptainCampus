import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/transit_contract.dart';
import '../../auth/presentation/providers/auth_provider.dart';

final notificationIdPattern = RegExp(r'^[A-Za-z0-9_-]{1,256}$');
const arrivalTapPrefix = 'arrival:';

String? notificationTapTarget(Map<String, dynamic> data) {
  if (data['type'] == 'bus_approaching') {
    final id = data['notificationId'];
    return id is String && notificationIdPattern.hasMatch(id)
        ? '$arrivalTapPrefix$id'
        : null;
  }
  final id = data['announcementId'];
  return id is String && notificationIdPattern.hasMatch(id) ? id : null;
}

class ArrivalTrackingTarget {
  const ArrivalTrackingTarget(this.busId, this.routeId);
  final String busId, routeId;
  String get location => Uri(
      path: '/home/live-map',
      queryParameters: {'bus': busId, 'route': routeId}).toString();
}

class StudentNotice {
  const StudentNotice({
    required this.id,
    required this.title,
    required this.message,
    required this.isRead,
    this.severity,
    this.timestamp,
    this.routeNames = const [],
    this.stopNames = const [],
    this.type,
  });
  final String id, title, message;
  final bool isRead;
  final String? severity;
  final String? type;
  final DateTime? timestamp;
  final List<String> routeNames, stopNames;

  factory StudentNotice.fromJson(Map<String, dynamic> json) => StudentNotice(
        id: json['id'] as String,
        title: json['title'] as String,
        message: json['message'] as String,
        severity: (json['severity'] ?? json['type']) as String?,
        type: json['type'] as String?,
        timestamp: DateTime.tryParse(json['createdAt'] as String? ?? ''),
        isRead: json['isRead'] == true,
        routeNames: (json['routeNames'] as List).cast<String>(),
        stopNames: (json['stopNames'] as List).cast<String>(),
      );
}

class StudentInbox {
  const StudentInbox(this.items, this.unreadCount);
  final List<StudentNotice> items;
  final int unreadCount;

  factory StudentInbox.fromJson(Map<String, dynamic> json) => StudentInbox(
        transitList(json['items'], StudentNotice.fromJson),
        json['unreadCount'] as int,
      );
}

class StudentNotificationPreferences {
  const StudentNotificationPreferences(this.values, this.campusArrivalMinutes,
      {this.studentArrivalMinutes});
  final Map<String, bool> values;
  final int? campusArrivalMinutes;
  final int? studentArrivalMinutes;
  bool get pushConsent => values['pushConsent'] == true;

  factory StudentNotificationPreferences.fromJson(Map<String, dynamic> json) =>
      StudentNotificationPreferences(
          Map.unmodifiable({
            for (final key in const [
              'pushConsent',
              'announcements',
              'busApproaching',
              'delays',
              'cancellations',
              'routeChanges'
            ])
              key: json[key] as bool,
          }),
          json['campusArrivalMinutes'] as int?,
          studentArrivalMinutes: json['studentArrivalMinutes'] as int?);
}

class StudentNotificationsRepository {
  StudentNotificationsRepository(this._api);
  final ApiClient _api;
  static const _wait = Duration(seconds: 8);

  Future<StudentInbox> inbox(String uid) async => StudentInbox.fromJson(_decode(
        await _api.forStudent(uid).get('/me/notifications').timeout(_wait),
      ));

  Future<void> markRead(String uid, String id) async {
    if (!notificationIdPattern.hasMatch(id)) {
      throw const FormatException('Invalid notification ID');
    }
    _decode(await _api
        .forStudent(uid)
        .patch('/me/notifications/$id', body: {'read': true}).timeout(_wait));
  }

  Future<ArrivalTrackingTarget> arrivalTracking(String uid, String id) async {
    if (!notificationIdPattern.hasMatch(id)) {
      throw const FormatException('Invalid notification ID');
    }
    final data = _decode(await _api
        .forStudent(uid)
        .get('/me/notifications/$id/tracking')
        .timeout(_wait));
    final bus = data['busId'], route = data['routeId'];
    if (bus is! String ||
        route is! String ||
        !notificationIdPattern.hasMatch(bus) ||
        !notificationIdPattern.hasMatch(route)) {
      throw const FormatException('Invalid tracking destination');
    }
    return ArrivalTrackingTarget(bus, route);
  }

  Future<void> markAllRead(String uid) async {
    _decode(await _api
        .forStudent(uid)
        .post('/me/notifications/read-all')
        .timeout(_wait));
  }

  Future<StudentNotificationPreferences> preferences(String uid) async =>
      StudentNotificationPreferences.fromJson(_decode(
        await _api
            .forStudent(uid)
            .get('/me/notification-preferences')
            .timeout(_wait),
      ));

  Future<StudentNotificationPreferences> savePreferences(
          String uid, Map<String, bool> values) async =>
      StudentNotificationPreferences.fromJson(_decode(await _api
          .forStudent(uid)
          .patch('/me/notification-preferences', body: values)
          .timeout(_wait)));

  Future<void> registerDevice(String uid, String id, String token) async {
    _decode(await _api.forStudent(uid).post('/me/notification-devices/$id',
        body: {'token': token}).timeout(_wait));
  }

  Future<void> removeDevice(String uid, String id) async {
    _decode(await _api
        .forStudent(uid)
        .delete('/me/notification-devices/$id')
        .timeout(_wait));
  }

  Map<String, dynamic> _decode(dynamic response) =>
      transitObject(transitData(response));
}

final studentNotificationsRepositoryProvider =
    Provider<StudentNotificationsRepository>(
  (ref) => StudentNotificationsRepository(ref.watch(apiTransportProvider)),
);

final inboxForStudentProvider =
    FutureProvider.autoDispose.family<StudentInbox, String>((ref, uid) {
  return ref.watch(studentNotificationsRepositoryProvider).inbox(uid);
});

final studentInboxProvider = Provider<AsyncValue<StudentInbox>>((ref) {
  final uid =
      ref.watch(authStateProvider.select((value) => value.asData?.value?.uid));
  if (uid == null) return const AsyncData(StudentInbox([], 0));
  return ref.watch(inboxForStudentProvider(uid));
});

final studentNotificationPreferencesProvider = FutureProvider.autoDispose
    .family<StudentNotificationPreferences, String>((ref, uid) {
  return ref.watch(studentNotificationsRepositoryProvider).preferences(uid);
});

final unreadNotificationsProvider = Provider<int>(
  (ref) {
    final state = ref.watch(studentInboxProvider);
    return state.hasError ? 0 : state.valueOrNull?.unreadCount ?? 0;
  },
);
