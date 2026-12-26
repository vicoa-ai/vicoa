import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/arrived_messages.dart';

void main() {
  test('what follows the last known message arrived', () {
    expect(arrivedMessageIds({'a', 'b'}, ['a', 'b', 'c', 'd']), ['c', 'd']);
    expect(arrivedMessageIds({'a', 'b'}, ['a', 'b']), isEmpty);
  });

  test('a first load, older history above and a catch-up burst are not arrivals', () {
    expect(arrivedMessageIds({}, ['a', 'b']), isEmpty);
    expect(arrivedMessageIds({'c'}, ['a', 'b', 'c']), isEmpty);
    expect(arrivedMessageIds({'a'}, ['a', 'b', 'c', 'd', 'e']), isEmpty);
  });
}
