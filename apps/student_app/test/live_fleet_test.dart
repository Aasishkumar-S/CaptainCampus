import 'package:flutter_test/flutter_test.dart';
import 'package:captain_campus/features/buses/data/repositories/live_fleet_subscription.dart';

Map<String, dynamic> frame(
        int sequence, bool full, Map<String, dynamic> locations,
        {String epoch = 'server-a'}) =>
    {
      'epoch': epoch,
      'sequence': sequence,
      'full': full,
      'locations': locations
    };
final point = <String, dynamic>{
  'busId': 'bus-a',
  'latitude': 10,
  'longitude': 78,
  'timestamp': 100,
  'source': 'phone_gps',
  'isStale': false
};

void main() {
  test(
      'fleet full and delta preserve selected buses and clear unavailable samples',
      () {
    final start = applyFleetFrame(null, frame(1, true, {'bus-a': point}))!;
    expect(start.locations['bus-a']?.isStale, isFalse);
    final next = applyFleetFrame(
        start,
        frame(2, false, {
          'bus-a': {...point, 'isStale': true}
        }))!;
    expect(next.locations['bus-a']?.isStale, isTrue);
    expect(applyFleetFrame(next, frame(1, true, {})), isNull);
    expect(applyFleetFrame(next, frame(3, false, {'bus-a': null}))!.locations,
        isEmpty);
  });
  test('fleet gaps, invalid data and new epochs require a full snapshot', () {
    final start = applyFleetFrame(null, frame(1, true, {'bus-a': point}))!;
    expect(() => applyFleetFrame(start, frame(3, false, {})),
        throwsFormatException);
    expect(() => applyFleetFrame(start, frame(2, false, {}, epoch: 'server-b')),
        throwsFormatException);
    expect(
        applyFleetFrame(start, frame(1, true, {}, epoch: 'server-b'))!
            .locations,
        isEmpty);
    expect(
        () => applyFleetFrame(
            start,
            frame(2, true, {
              'bus-a': {...point, 'latitude': 999}
            })),
        throwsFormatException);
  });
}
