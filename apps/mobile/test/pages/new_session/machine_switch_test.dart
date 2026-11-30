// Switching machines in the new-session composer keeps the project the folder
// belongs to: its folder on the new machine (same subfolder), or "Set project
// location" first when it isn't set up there; the switch happens only once
// that is saved.

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';
import 'package:vicoa/pages/new_session/new_session_model.dart';

/// A machine that is online when [online] (a fresh heartbeat). Machines that
/// the composer actually switches to are kept offline below, so the switch
/// never reaches for a live daemon.
Map<String, dynamic> _machine(String id, {bool online = false, List<String> recent = const []}) => {
      'machine_id': id,
      'display_name': id,
      if (online) 'last_heartbeat_at': DateTime.now().toUtc().toIso8601String(),
      'recent_directories': recent,
    };

Map<String, dynamic> _project(List<Map<String, String>> directories) => {
      'id': 'p1',
      'name': 'app',
      'directories': directories,
    };

NewSessionModel _model({required List<Map<String, dynamic>> machines, required List<Map<String, dynamic>> projects, String directory = '~/code/app/apps/web'}) {
  // Untyped lists, as the API hands them over.
  final model = NewSessionModel()
    ..machines = <dynamic>[...machines]
    ..projects = <dynamic>[...projects]
    ..selectedMachineId = 'mini';
  model.directoryController.text = directory;
  return model;
}

void main() {
  setUp(() async {
    kEnableDebugLogging = false;
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
  });

  test('a machine that has the project opens it there, at the same subfolder', () {
    final model = _model(
      machines: [_machine('mini'), _machine('book')],
      projects: [
        _project([
          {'machine_id': 'mini', 'local_path': '~/code/app'},
          {'machine_id': 'book', 'local_path': '/srv/app'},
        ]),
      ],
    );
    model.switchMachine('book');
    expect(model.selectedMachineId, 'book');
    expect(model.directoryController.text, '/srv/app/apps/web');
  });

  test("a machine it isn't set up on asks where it lives first, and stays put", () {
    final model = _model(
      machines: [_machine('mini'), _machine('book', online: true)],
      projects: [
        _project([{'machine_id': 'mini', 'local_path': '~/code/app'}]),
      ],
    );
    Map<String, dynamic>? askedProject;
    dynamic askedMachine;
    model.onRequestProjectLocation = (project, machine) {
      askedProject = project;
      askedMachine = machine;
    };
    model.switchMachine('book');
    expect(askedProject?['id'], 'p1');
    expect(askedMachine['machine_id'], 'book');
    // Cancelling leaves everything as it was.
    expect(model.selectedMachineId, 'mini');
    expect(model.directoryController.text, '~/code/app/apps/web');
  });

  test('saving the location switches to that machine, in that folder', () {
    final model = _model(
      machines: [_machine('mini'), _machine('book')],
      projects: [
        _project([{'machine_id': 'mini', 'local_path': '~/code/app'}]),
      ],
    );
    model.replaceProject(_project([
      {'machine_id': 'mini', 'local_path': '~/code/app'},
      {'machine_id': 'book', 'local_path': '~/src/app'},
    ]));
    model.useFolder('book', '~/src/app');
    expect(model.selectedMachineId, 'book');
    expect(model.directoryController.text, '~/src/app');
    expect(model.pickerProjects.single.path, '~/src/app');
    expect(model.unlinkedProjects, isEmpty);
  });

  test("with no project, the machine's own folder", () {
    final model = _model(
      machines: [_machine('mini'), _machine('book', recent: ['~/notes'])],
      projects: const [],
      directory: '~/scratch',
    );
    model.switchMachine('book');
    expect(model.selectedMachineId, 'book');
    expect(model.directoryController.text, '~/notes');
  });

  test('picking the machine already selected keeps the folder', () {
    final model = _model(
      machines: [_machine('mini', recent: ['~/elsewhere'])],
      projects: [
        _project([{'machine_id': 'mini', 'local_path': '~/code/app'}]),
      ],
    );
    model.switchMachine('mini');
    expect(model.selectedMachineId, 'mini');
    expect(model.directoryController.text, '~/code/app/apps/web');
  });
}
