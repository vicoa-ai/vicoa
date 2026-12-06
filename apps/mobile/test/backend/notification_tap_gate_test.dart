import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/push_notifications/notification_tap_gate.dart';

void main() {
  group('NotificationTapGate', () {
    late bool ready;
    late DateTime now;
    late List<Map<String, dynamic>> delivered;
    late NotificationTapGate gate;

    setUp(() {
      ready = false;
      now = DateTime(2026, 12, 6, 10);
      delivered = [];
      gate = NotificationTapGate(isReady: () => ready, deliver: delivered.add, now: () => now);
    });

    test('delivers at once when the app is ready', () {
      ready = true;
      gate.handle({'instanceId': 'a'});
      expect(delivered, [
        {'instanceId': 'a'}
      ]);
      expect(gate.hasPending, isFalse);
    });

    test('holds a cold-start tap until a retry finds the app ready', () {
      gate.handle({'instanceId': 'a'});
      gate.retry();
      expect(delivered, isEmpty);
      expect(gate.hasPending, isTrue);

      ready = true;
      now = now.add(const Duration(seconds: 3));
      gate.retry();
      expect(delivered, [
        {'instanceId': 'a'}
      ]);
      expect(gate.hasPending, isFalse);

      // Delivered once only.
      gate.retry();
      expect(delivered, hasLength(1));
    });

    test('a newer tap replaces the one waiting', () {
      gate.handle({'instanceId': 'a'});
      gate.handle({'instanceId': 'b'});
      ready = true;
      gate.retry();
      expect(delivered, [
        {'instanceId': 'b'}
      ]);
    });

    test('a tap that arrives once ready wins over the waiting one', () {
      gate.handle({'instanceId': 'a'});
      ready = true;
      gate.handle({'instanceId': 'b'});
      gate.retry();
      expect(delivered, [
        {'instanceId': 'b'}
      ]);
    });

    test('drops a tap that waited longer than the ttl', () {
      gate.handle({'instanceId': 'a'});
      now = now.add(const Duration(minutes: 2));
      ready = true;
      gate.retry();
      expect(delivered, isEmpty);
      expect(gate.hasPending, isFalse);
    });
  });
}
