import 'package:flutter_test/flutter_test.dart';
import 'package:captain_campus/core/constants/app_constants.dart';

void main() {
  test('Captain Campus application configuration', () {
    expect(AppConstants.appName, 'Captain Campus');

    expect(
      AppConstants.apiBaseUrl,
      'https://captain-campus-api.onrender.com/api/v1',
    );
  });
}