import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';
import 'package:vicoa/pages/new_session/new_session_model.dart';

const _project = {
  'id': 'p1',
  'name': 'app',
  'directories': [
    {'machine_id': 'mini', 'local_path': '~/code/app'},
    {'machine_id': 'book', 'local_path': '/srv/app'},
  ],
};

void main() {
  setUp(() async {
    kEnableDebugLogging = false;
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
  });

  NewSessionModel model({String? seedMachineId}) => NewSessionModel(seedProjectId: 'p1', seedMachineId: seedMachineId)
    ..machines = <dynamic>[
      {'machine_id': 'mini', 'display_name': 'mini', 'last_heartbeat_at': DateTime.now().toUtc().toIso8601String()},
      {'machine_id': 'book', 'display_name': 'book'},
    ]
    ..projects = <dynamic>[_project]
    ..selectedMachineId = 'mini'
    ..machinesRestored = true;

  test('starts on the machine the row was under, though it is offline', () {
    final m = model(seedMachineId: 'book')..applySeedProject();
    expect(m.selectedMachineId, 'book');
    expect(m.directoryController.text, '/srv/app');
  });

  test('without one, starts on an online machine that has the project', () {
    final m = model()..applySeedProject();
    expect(m.selectedMachineId, 'mini');
    expect(m.directoryController.text, '~/code/app');
  });
}
