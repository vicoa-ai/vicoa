// Spec for "Shared with me" in the Home model:
//   - it is built from the shared list and the shared projects, newest first,
//     and never lands in the user's own groups (any grouping, the Machines
//     view included);
//   - Home's Status, Agent and Date filters apply to its sessions; a shared
//     project keeps its header when none pass, an owner group goes;
//   - the user's own list filters exactly as before (one test of a session for
//     both lists now).

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/pages/home/home_model.dart';

const ada = {'type': 'user', 'id': 'ada', 'name': 'Ada'};

String ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();

Map<String, dynamic> row(String id,
        {String? projectId,
        String status = 'ACTIVE',
        String agent = 'claude code',
        Duration age = const Duration(minutes: 5),
        Map<String, dynamic>? owner,
        String? machineId}) =>
    {
      'id': id,
      'status': status,
      'agent_type_name': agent,
      'project_id': projectId,
      'started_at': ago(age),
      'latest_message_at': ago(age),
      'machine_id': machineId,
      if (owner != null) 'owner': owner,
    };

Map<String, dynamic> sharedProject(String id, {List<String> scopes = const ['tasks', 'sessions']}) =>
    {'id': id, 'name': id, 'is_archived': false, 'owner': ada, 'role': 'viewer', 'scopes': scopes};

List<List<Object>> shape(HomeModel model) => [
      for (final g in model.getSharedGroups()) [g.key, g.instances.map((i) => i['id']).toList()],
    ];

void main() {
  // The Time grouping names its days in the app's language.
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
    SessionLiveness.instance
      ..reset()
      ..socketUp()
      ..listSynced();
  });
  tearDown(SessionLiveness.instance.reset);

  HomeModel model() => HomeModel()
    ..agentInstances = [row('mine', projectId: 'own', machineId: 'm1')]
    ..projects = [
      {
        'id': 'own',
        'name': 'own',
        'is_archived': false,
        'owner': null,
        'directories': ['/x']
      },
      sharedProject('alpha'),
      sharedProject('board', scopes: ['tasks']),
    ]
    ..sharedInstances = [
      row('old', projectId: 'alpha', owner: ada, age: const Duration(days: 3), status: 'COMPLETED'),
      row('new', projectId: 'alpha', owner: ada),
      row('solo', owner: ada, agent: 'codex'),
    ];

  test('groups the shared sessions newest first, after nothing of your own', () {
    final m = model();
    expect(shape(m), [
      [
        'alpha',
        ['new', 'old']
      ],
      ['board', <Object>[]],
      [
        'owner:ada',
        ['solo']
      ],
    ]);
    expect(m.hasSharedGroups, isTrue);
    for (final groupBy in ['Time', 'Status', 'Project']) {
      m.selectedGroupBy = groupBy;
      final own = m.getGroupedSessions().expand((g) => g.sessions).map((s) => s['id']).toSet();
      expect(own, {'mine'}, reason: groupBy);
    }
    m.displayMachines = true;
    final inMachines =
        m.getMachineSections().sections.expand((s) => s.groups).expand((g) => g.sessions).map((s) => s['id']).toSet();
    expect(inMachines, {'mine'});
  });

  test("Home's status filter applies, keeping a shared project's header", () {
    final m = model()..selectedTab = 'Closed';
    expect(shape(m), [
      [
        'alpha',
        ['old']
      ],
      ['board', <Object>[]],
    ]);
    m.selectedTab = 'Active';
    expect(shape(m), [
      [
        'alpha',
        ['new']
      ],
      ['board', <Object>[]],
      [
        'owner:ada',
        ['solo']
      ],
    ]);
  });

  test("Home's agent and date filters apply", () {
    final m = model()..selectedAgentType = 'Codex';
    expect(shape(m), [
      ['alpha', <Object>[]],
      ['board', <Object>[]],
      [
        'owner:ada',
        ['solo']
      ],
    ]);
    m
      ..selectedAgentType = 'All'
      ..selectedDateRange = 'Today';
    expect(shape(m).first, [
      'alpha',
      ['new'],
    ]);
  });

  test('nothing shared: no group', () {
    final m = HomeModel()..agentInstances = [row('mine')];
    expect(m.getSharedGroups(), isEmpty);
    expect(m.hasSharedGroups, isFalse);
  });

  test('your own list filters as before', () {
    final m = HomeModel()
      ..agentInstances = [
        row('a', status: 'ACTIVE'),
        row('b', status: 'AWAITING_INPUT', agent: 'codex'),
        row('c', status: 'REVIEWED'),
        row('d', status: 'COMPLETED', age: const Duration(days: 10)),
      ];
    List<Object?> ids() => m.getFilteredSessions().map((s) => s['id']).toList();
    expect(ids(), ['a', 'b', 'c', 'd']);
    m.selectedTab = 'In review';
    expect(ids(), ['b']);
    m.selectedTab = 'Done';
    expect(ids(), ['c']);
    m.selectedTab = 'Active';
    expect(ids(), ['a', 'b', 'c']);
    m.selectedTab = 'Closed';
    expect(ids(), ['d']);
    m
      ..selectedTab = 'All'
      ..selectedAgentType = 'Codex';
    expect(ids(), ['b']);
    m
      ..selectedAgentType = 'All'
      ..selectedDateRange = 'Last 7 Days';
    expect(ids(), ['a', 'b', 'c']);
    final today = DateTime.now();
    m
      ..selectedDateRange = 'Custom'
      ..customDateRange =
          DateTimeRange(start: today.subtract(const Duration(days: 12)), end: today.subtract(const Duration(days: 9)));
    expect(ids(), ['d']);
  });
}
