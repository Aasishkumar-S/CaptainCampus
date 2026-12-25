import 'dart:convert';
import 'package:http/http.dart' as http;
import '../../staging.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../constants/app_constants.dart';
import '../../features/auth/data/repositories/auth_repository.dart';
import '../../features/auth/presentation/providers/auth_provider.dart';

class _StagingClient extends http.BaseClient {
  _StagingClient(this.client);
  final http.Client client;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) {
    if (request.url.origin != Uri.parse(stagingApi).origin ||
        request.url.userInfo.isNotEmpty || !request.url.path.startsWith('/api/v1/')) {
      throw StateError('Staging API mismatch.');
    }
    request.followRedirects = false;
    return client.send(request);
  }

  @override
  void close() => client.close();
}

class ApiException implements Exception {
  final String message;
  final int statusCode;
  final String? code;

  ApiException({
    required this.message,
    required this.statusCode,
    this.code,
  });

  @override
  String toString() =>
      'ApiException(statusCode: $statusCode, message: $message, code: $code)';
}

final apiTransportProvider = Provider<ApiClient>((ref) {
  final authRepository = ref.watch(authRepositoryProvider);
  final client = http.Client();
  ref.onDispose(client.close);
  return ApiClient(authRepository: authRepository, client: client);
});

final apiClientProvider = Provider<ApiClient>((ref) {
  final uid = ref.watch(authStateProvider.select((state) => state.value?.uid));
  return ref.watch(apiTransportProvider).forStudent(uid);
});

class ApiClient {
  final String baseUrl;
  final AuthRepository _authRepository;
  final http.Client _client;
  final String? _studentUid;
  final bool _requiresStudent;

  ApiClient({
    String? baseUrl,
    required AuthRepository authRepository,
    http.Client? client,
    String? studentUid,
    bool requiresStudent = false,
  })  : baseUrl = baseUrl ?? AppConstants.apiBaseUrl,
        _authRepository = authRepository,
        _client = staging ? _StagingClient(client ?? http.Client()) : client ?? http.Client(),
        _studentUid = studentUid,
        _requiresStudent = requiresStudent;

  ApiClient forStudent(String? uid) => ApiClient(
        baseUrl: baseUrl,
        authRepository: _authRepository,
        client: _client,
        studentUid: uid,
        requiresStudent: true,
      );

  bool get viewerSessionActive =>
      _requiresStudent &&
      _studentUid != null &&
      _authRepository.currentUser?.uid == _studentUid;

  Future<String> viewerToken({bool forceRefresh = false}) async {
    if (!viewerSessionActive) throw StateError('Student session changed');
    final uid = _studentUid!;
    final token = forceRefresh
        ? await _authRepository.currentUser!.getIdToken(true)
        : await _authRepository.getIdTokenForUser(uid);
    if (token == null || !viewerSessionActive) {
      throw StateError('Student session changed');
    }
    return token;
  }

  Future<Map<String, String>> _getHeaders(
      {Map<String, String>? extraHeaders, bool authenticated = true}) async {
    final headers = <String, String>{
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };

    if (authenticated) {
      final uid = _studentUid;
      if (_requiresStudent && uid == null) {
        throw ApiException(
            message: 'Student session required',
            statusCode: 401,
            code: 'UNAUTHORIZED');
      }
      final token = uid == null
          ? await _authRepository.getIdToken()
          : await _authRepository.getIdTokenForUser(uid);
      if (token != null && token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }
    }

    if (extraHeaders != null) {
      headers.addAll(extraHeaders);
    }

    return headers;
  }

  Future<dynamic> getCampusSupport() async {
    final response = await _client.get(Uri.parse('$baseUrl/settings/support'),
        headers: await _getHeaders(authenticated: false));
    return _handleResponse(response);
  }

  Future<dynamic> get(
    String path, {
    Map<String, String>? queryParameters,
    Map<String, String>? headers,
  }) async {
    Uri uri = Uri.parse('$baseUrl$path');
    if (queryParameters != null && queryParameters.isNotEmpty) {
      uri = uri.replace(queryParameters: queryParameters);
    }

    final requestHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client.get(uri, headers: requestHeaders);
    return _handleResponse(response);
  }

  Future<dynamic> post(
    String path, {
    dynamic body,
    Map<String, String>? headers,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final requestHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client.post(
      uri,
      headers: requestHeaders,
      body: body != null ? jsonEncode(body) : null,
    );
    return _handleResponse(response);
  }

  Future<dynamic> patch(
    String path, {
    dynamic body,
    Map<String, String>? headers,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final requestHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client.patch(
      uri,
      headers: requestHeaders,
      body: body != null ? jsonEncode(body) : null,
    );
    return _handleResponse(response);
  }

  Future<dynamic> delete(
    String path, {
    dynamic body,
    Map<String, String>? headers,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final requestHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client.delete(
      uri,
      headers: requestHeaders,
      body: body != null ? jsonEncode(body) : null,
    );
    return _handleResponse(response);
  }

  dynamic _handleResponse(http.Response response) {
    dynamic responseData;
    try {
      if (response.body.isNotEmpty) {
        responseData = jsonDecode(response.body);
      }
    } catch (_) {
      responseData = response.body;
    }

    if (response.statusCode >= 200 && response.statusCode < 300) {
      return responseData;
    }

    String message = 'An unexpected error occurred';
    String? code;

    if (responseData is Map<String, dynamic>) {
      message = responseData['error']?['message'] as String? ??
          responseData['message'] as String? ??
          response.reasonPhrase ??
          message;
      code = responseData['error']?['code'] as String? ??
          responseData['code'] as String?;
    } else if (response.reasonPhrase != null) {
      message = response.reasonPhrase!;
    }

    throw ApiException(
      message: message,
      statusCode: response.statusCode,
      code: code,
    );
  }
}
