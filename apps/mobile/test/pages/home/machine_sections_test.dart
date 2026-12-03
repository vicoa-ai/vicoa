// The Home Machines view: sessions split by the machine they ran on.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/pages/home/machine_sections.dart';

Map<String, dynamic> _session(String id, String? machineId) => {'id': id, if (machineId != null) 'machine_id': machineId};

void main() {
  group('sessionsSpanMachines', () {
    test('needs sessions of two different machines', () {
      expect(sessionsSpanMachines([]), isFalse);
      expect(sessionsSpanMachines([_session('a', 'desk'), _session('b', 'desk'), _session('c', null)]), isFalse);
      expect(sessionsSpanMachines([_session('a', 'desk'), _session('b', 'laptop')]), isTrue);
    });
  });

  group('sessionsByMachine', () {
    test('online machines first, then offline, then no machine; each by its newest session', () {
      // Newest first, as Home sorts them.
      final sessions = [
        _session('1', 'cloud'),
        _session('2', null),
        _session('3', 'laptop'),
        _session('4', 'desk'),
        _session('5', 'laptop'),
      ];
      final sections = sessionsByMachine(sessions, (id) => id != 'cloud');
      expect(sections.map((s) => s.machineId), ['laptop', 'desk', 'cloud', null]);
      expect(sections.first.sessions.map((s) => s['id']), ['3', '5']);
      expect(sections.last.sessions.map((s) => s['id']), ['2']);
    });

    test('an empty list has no sections', () {
      expect(sessionsByMachine([], (_) => true), isEmpty);
    });
  });
}
