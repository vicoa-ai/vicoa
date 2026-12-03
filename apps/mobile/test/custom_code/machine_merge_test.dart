// Folding a live machine row into the list Home's Machines view reads.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/machine_utils.dart';

void main() {
  group('mergeMachineInPlace', () {
    final list = [
      {'machine_id': 'b', 'last_heartbeat_at': '2026-12-03T10:00:00Z', 'position': 0, 'recent_directories': ['/b']},
      {'machine_id': 'a', 'last_heartbeat_at': '2026-12-03T10:00:00Z', 'position': 1, 'recent_directories': ['/a']},
    ];

    test('refreshes the heartbeat where the row stands, keeping its rank and folders', () {
      final merged = mergeMachineInPlace(list, {
        'id': 'a',
        'last_heartbeat_at': '2026-12-03T10:05:00Z',
        'machine_metadata': {'cli_version': '1.10.4'},
      })!;
      expect(merged.map(machineId), ['b', 'a']);
      final a = merged[1] as Map;
      expect(a['last_heartbeat_at'], '2026-12-03T10:05:00Z');
      expect(a['position'], 1);
      expect(a['recent_directories'], ['/a']);
      expect(a['metadata'], {'cli_version': '1.10.4'});
      // The input list is left as it was.
      expect((list[1])['last_heartbeat_at'], '2026-12-03T10:00:00Z');
    });

    test('is null for a machine the list lacks', () {
      expect(mergeMachineInPlace(list, {'id': 'z', 'last_heartbeat_at': '2026-12-03T10:05:00Z'}), isNull);
    });
  });
}
