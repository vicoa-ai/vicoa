import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/pages/home/home_model.dart';

Map<String, dynamic> _project(String id, List<String> machines, {bool archived = false}) => {
      'id': id,
      'name': id,
      'is_archived': archived,
      'owner': null,
      'directories': [
        for (final m in machines) {'machine_id': m, 'local_path': '~/$id'},
      ],
    };

Map<String, dynamic> _session(String id, String projectId, String machineId, {String status = 'ACTIVE'}) => {
      'id': id,
      'status': status,
      'project_id': projectId,
      'machine_id': machineId,
      'started_at': DateTime.now().toUtc().toIso8601String(),
    };

List<List<Object?>> _shape(HomeModel m) => [
      for (final s in m.getMachineSections().sections) [s.machineId, for (final g in s.groups) '${g.key}${g.isEmptyProject ? ' (empty)' : ''}'],
    ];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
  });

  HomeModel model(List<Map<String, dynamic>> sessions) => HomeModel()
    ..selectedGroupBy = 'Project'
    ..selectedTab = 'Active'
    ..displayMachines = true
    ..machines = [
      {'machine_id': 'mini', 'display_name': 'mini'},
      {'machine_id': 'book', 'display_name': 'book'},
      {'machine_id': 'bare', 'display_name': 'bare'},
    ]
    ..projects = [
      _project('app', ['mini', 'book']),
      _project('notes', ['mini']),
      _project('old', ['bare'], archived: true),
    ]
    ..agentInstances = sessions;

  test('the Machines view lists a project under each machine it has a folder on', () {
    expect(_shape(model([_session('s1', 'app', 'mini')])), [
      ['mini', 'app', 'notes (empty)'],
      ['book', 'app (empty)'],
    ]);
  });

  test('the last session closing leaves the project in place, with the view or without', () {
    final m = model([_session('s1', 'notes', 'mini', status: 'COMPLETED')]);
    expect(_shape(m).first, ['mini', 'app (empty)', 'notes (empty)']);
    expect(m.hasEmptyProjectGroups, isTrue);
    m.displayMachines = false;
    expect(m.getGroupedSessions().map((g) => g.key), ['app', 'notes']);
  });

  test('only the Project grouping lists them', () {
    final m = model([_session('s1', 'app', 'mini')])..selectedGroupBy = 'Status';
    expect(m.getMachineSections().sections.map((s) => s.machineId), ['mini']);
    expect(m.hasEmptyProjectGroups, isFalse);
  });
}
