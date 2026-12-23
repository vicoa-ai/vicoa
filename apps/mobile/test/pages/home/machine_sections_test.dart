// The Home Machines view: sessions split by the machine they ran on.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/pages/home/machine_sections.dart';

Map<String, dynamic> _session(String id, String? machineId) => {'id': id, if (machineId != null) 'machine_id': machineId};

void main() {
  group('sessionsByMachine', () {
    test('follows the machine order, whatever the sessions\' activity; no machine last', () {
      // Newest first, as Home sorts them.
      final sessions = [
        _session('1', 'cloud'),
        _session('2', null),
        _session('3', 'laptop'),
        _session('4', 'desk'),
        _session('5', 'laptop'),
      ];
      final sections = sessionsByMachine(sessions, ['desk', 'cloud', 'laptop']);
      expect(sections.map((s) => s.machineId), ['desk', 'cloud', 'laptop', null]);
      expect(sections[2].sessions.map((s) => s['id']), ['3', '5']);
      expect(sections.last.sessions.map((s) => s['id']), ['2']);
    });

    test('a machine missing from the order follows the known ones, by id', () {
      final sessions = [
        _session('1', 'zeta'),
        _session('2', null),
        _session('3', 'alpha'),
        _session('4', 'known'),
      ];
      expect(sessionsByMachine(sessions, ['known']).map((s) => s.machineId), ['known', 'alpha', 'zeta', null]);
      // The list not loaded yet: still a fixed order, not one by activity.
      expect(sessionsByMachine(sessions, []).map((s) => s.machineId), ['alpha', 'known', 'zeta', null]);
    });

    test('a machine that has only a project folder is listed, in its place in the order', () {
      final projects = [
        {
          'id': 'p',
          'directories': [
            {'machine_id': 'desk', 'local_path': '/x'},
            {'machine_id': 'cloud', 'local_path': '/x'},
          ]
        },
      ];
      final sections = sessionsByMachine([_session('1', 'cloud')], ['desk', 'cloud', 'bare'], projects: projects);
      expect(sections.map((s) => s.machineId), ['desk', 'cloud']);
      expect(sections.first.sessions, isEmpty);
    });

    test('an empty list has no sections', () {
      expect(sessionsByMachine([], const []), isEmpty);
    });
  });
}
