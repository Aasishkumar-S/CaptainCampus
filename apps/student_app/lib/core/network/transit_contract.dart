import 'dart:async';

import 'package:http/http.dart' show ClientException;

import 'api_client.dart';

Object? transitData(dynamic response) {
  if (response is Map &&
      response['success'] == true &&
      response.containsKey('data')) {
    return response['data'];
  }
  throw const FormatException('Unexpected transit response');
}

Map<String, dynamic> transitObject(Object? value) {
  if (value is Map<String, dynamic>) return value;
  throw const FormatException('Expected a transit record');
}

List<T> transitList<T>(Object? value, T Function(Map<String, dynamic>) decode) {
  if (value is! List) throw const FormatException('Expected a transit list');
  return value.map((row) => decode(transitObject(row))).toList();
}

String transitError(Object? error) {
  if (error is ClientException || error is TimeoutException) {
    return 'The transit service is unreachable. Check your connection and try again.';
  }
  if (error is FormatException) {
    return 'The transit service returned an unreadable response.';
  }
  if (error is ApiException) {
    if (error.code == 'CAMPUS_UNCONFIGURED') {
      return 'The college destination has not been configured.';
    }
    if (error.code == 'INELIGIBLE_BOARDING_STOP') {
      return 'Choose an eligible boarding stop other than the college.';
    }
    if (error.code == 'STOP_NOT_ON_ROUTE') {
      return 'This route does not serve the selected stop.';
    }
    if (error.code == 'DESTINATION_UNAVAILABLE') {
      return 'The destination is currently unavailable.';
    }
    if (error.statusCode == 401 || error.statusCode == 403) {
      return 'Transit access could not be verified.';
    }
    if (error.statusCode == 404) return 'This record is no longer available.';
    return 'The transit server could not complete the request.';
  }
  return 'Transit data could not be loaded. Check your connection and try again.';
}
