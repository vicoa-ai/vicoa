// Spec for folding a fresh copy of the session list into the one on screen:
//   - a snapshot never moves a row's latest message or heartbeat back in time;
//   - socket rows that landed while the fetch ran are laid back over it;
//   - timestamps compare as instants, not as text.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/pages/home/instance_merge.dart';

void main() {
  group('isLaterTimestamp', () {
    test('compares instants, not strings', () {
      // As text, "…:00Z" sorts after "…:00.500Z" ('Z' > '.').
      expect(isLaterTimestamp('2026-12-04T10:00:00.500Z', '2026-12-04T10:00:00Z'), isTrue);
      expect(isLaterTimestamp('2026-12-04T10:00:00Z', '2026-12-04T10:00:00.500Z'), isFalse);
    });

    test('anything beats a missing value; a missing value beats nothing', () {
      expect(isLaterTimestamp('2026-12-04T10:00:00Z', null), isTrue);
      expect(isLaterTimestamp(null, '2026-12-04T10:00:00Z'), isFalse);
      expect(isLaterTimestamp('garbage', null), isFalse);
    });
  });

  group('keepNewerProgress', () {
    test("keeps the newer message the socket delivered over an older snapshot's", () {
      final out = keepNewerProgress(
        {'id': 'a', 'status': 'AWAITING_INPUT', 'latest_message_at': '2026-12-04T10:00:00Z', 'latest_message': 'old'},
        {'id': 'a', 'status': 'ACTIVE', 'latest_message_at': '2026-12-04T10:05:00Z', 'latest_message': 'new'},
      );
      expect(out['latest_message_at'], '2026-12-04T10:05:00Z');
      expect(out['latest_message'], 'new');
      // Everything else is the snapshot's.
      expect(out['status'], 'AWAITING_INPUT');
    });

    test('takes the snapshot when it is ahead', () {
      final incoming = {'id': 'a', 'latest_message_at': '2026-12-04T10:05:00Z', 'last_heartbeat_at': '2026-12-04T10:05:00Z'};
      final out = keepNewerProgress(incoming, {'id': 'a', 'latest_message_at': '2026-12-04T10:00:00Z', 'last_heartbeat_at': '2026-12-04T10:00:00Z'});
      expect(identical(out, incoming), isTrue);
    });

    test('keeps the newer heartbeat', () {
      final out = keepNewerProgress(
        {'id': 'a', 'last_heartbeat_at': '2026-12-04T10:00:00Z'},
        {'id': 'a', 'last_heartbeat_at': '2026-12-04T10:01:00Z'},
      );
      expect(out['last_heartbeat_at'], '2026-12-04T10:01:00Z');
    });
  });

  group('reconcileRows', () {
    test('lays a status the socket delivered mid-fetch over the snapshot', () {
      // The fetch read the row as ACTIVE; while it was in flight the agent
      // asked a question. Without the patch the snapshot wins and the socket
      // never sends that frame again.
      final rows = reconcileRows(
        [
          {'id': 'a', 'status': 'ACTIVE', 'name': 'Fix the build'},
          {'id': 'b', 'status': 'ACTIVE'},
        ],
        const [],
        patches: {
          'a': {'status': 'AWAITING_INPUT'},
        },
      );
      expect((rows[0] as Map)['status'], 'AWAITING_INPUT');
      expect((rows[0] as Map)['name'], 'Fix the build');
      expect((rows[1] as Map)['status'], 'ACTIVE');
    });

    test('a patch does not move the heartbeat back past the snapshot', () {
      final rows = reconcileRows(
        [
          {'id': 'a', 'last_heartbeat_at': '2026-12-04T10:01:00Z'},
        ],
        const [],
        patches: {
          'a': {'last_heartbeat_at': '2026-12-04T10:00:00Z', 'status': 'ACTIVE'},
        },
      );
      expect((rows[0] as Map)['last_heartbeat_at'], '2026-12-04T10:01:00Z');
      expect((rows[0] as Map)['status'], 'ACTIVE');
    });

    test('keeps the on-screen latest message when the copy is behind', () {
      final rows = reconcileRows(
        [
          {'id': 'a', 'latest_message_at': '2026-12-04T10:00:00Z'},
          'not a map',
          {'name': 'no id'},
        ],
        [
          {'id': 'a', 'latest_message_at': '2026-12-04T10:03:00Z', 'latest_message': 'done'},
        ],
      );
      expect((rows[0] as Map)['latest_message_at'], '2026-12-04T10:03:00Z');
      expect((rows[0] as Map)['latest_message'], 'done');
      expect(rows[1], 'not a map');
      expect(rows[2], {'name': 'no id'});
    });

    test('keeps the order and the ids of the fresh rows', () {
      final rows = reconcileRows(
        [
          {'id': 'b'},
          {'id': 'a'},
        ],
        [
          {'id': 'a'},
          {'id': 'c'},
        ],
      );
      expect(rows.map((r) => (r as Map)['id']).toList(), ['b', 'a']);
    });
  });
}
