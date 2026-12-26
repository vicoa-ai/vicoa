import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/custom_code/utils/task_utils.dart' as tutils;
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';
import 'package:vicoa/pages/tasks/task_detail_sheet.dart';
import 'package:vicoa/pages/tasks/tasks_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

const _tasks = '/api/v1/tasks';
const _projects = '/api/v1/projects';
const _labels = '/api/v1/task-labels';
const _couldNotLoad = "Couldn't load tasks";
const _saveFailed = "Couldn't save task. Please try again.";

final _alpha = uuid(1), _beta = uuid(2), _rocket = uuid(11), _bug = uuid(21), _docs = uuid(22);

final _labelRows = [
  {'id': _bug, 'name': 'bug', 'color': '#ec4899'},
  {'id': _docs, 'name': 'docs', 'color': '#3b82f6'},
];

Map<String, dynamic> _task(String id, String title, {String status = 'todo', String? description}) => {
      'id': id,
      'title': title,
      'description': description,
      'status': status,
      'priority': 'medium',
      'project_id': _rocket,
      'labels': [..._labelRows],
      'open_questions': [],
      'created_at': '2026-09-01T10:00:00Z',
    };

final _tab = ValueNotifier<int>(0);

class _FakeShell extends StatelessWidget {
  const _FakeShell();

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<int>(
        valueListenable: _tab,
        builder: (_, index, __) => IndexedStack(
          index: index,
          children: const [TasksWidget(), Scaffold(body: Text('other tab'))],
        ),
      );
}

Future<void> _background(WidgetTester tester) async {
  for (final s in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
    tester.binding.handleAppLifecycleStateChanged(s);
  }
  await settle(tester);
}

Future<void> _foreground(WidgetTester tester) async {
  for (final s in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
    tester.binding.handleAppLifecycleStateChanged(s);
  }
  await settle(tester);
}

Future<void> _show(WidgetTester tester, int index) async {
  _tab.value = index;
  await settle(tester);
}

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  late FakeVicoaApi api;

  /// A PATCH changes only the keys it gets, as the backend does.
  late Map<String, Map<String, dynamic>> server;

  void serveTask(String id) {
    api.responses['$_tasks/$id'] = (_) => server[id];
    api.responses['PATCH $_tasks/$id'] = (Object? body) {
      final task = server[id]!;
      for (final MapEntry(:key, :value) in (body as Map<String, dynamic>).entries) {
        if (key == 'label_ids') {
          task['labels'] = [for (final l in _labelRows) if ((value as List).contains(l['id'])) l];
        } else {
          task[key] = value;
        }
      }
      return task;
    };
  }

  setUp(() {
    api = FakeVicoaApi();
    _tab.value = 0;
    server = {_alpha: _task(_alpha, 'Alpha'), _beta: _task(_beta, 'Beta')};
    api.responses.addAll({
      _tasks: (_) => server.values.toList(),
      '/api/v1/auth/me': {'id': 'ada'},
      _projects: [
        {'id': _rocket, 'name': 'Rocket'},
      ],
      _labels: _labelRows,
    });
    serveTask(_alpha);
    serveTask(_beta);
    MainTabsController.instance.openTaskId.value = null;
  });

  void tabTest(String name, Future<void> Function(WidgetTester) body) => testWidgets(
        name,
        (tester) => api.run(() async {
          await pumpRouter(tester, linkTestRouter(tabs: const _FakeShell()));
          await body(tester);
          await tester.pumpWidget(const SizedBox());
          // Outlasts the idle-close timer `VicoaWsClient` starts when a sheet closes.
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  int reads() => api.getsOf(_tasks);
  List<Object?> patches(String id) => api.bodies['PATCH $_tasks/$id'] ?? const [];
  dynamic row(String id) => TasksModel.ofTab!.taskById(id);

  group('the list reloads', () {
    tabTest('when the tab is shown again, not while another tab is shown', (tester) async {
      expect(reads(), 1);
      await _show(tester, 1);
      expect(reads(), 1);
      await _show(tester, 0);
      expect(reads(), 2);
    });

    tabTest('when the app comes back to the foreground with the tab shown', (tester) async {
      await _background(tester);
      expect(reads(), 1);
      await _foreground(tester);
      expect(reads(), 2);
    });

    tabTest('not when the app comes back with another tab shown; then once the tab is shown', (tester) async {
      await _show(tester, 1);
      await _background(tester);
      await _foreground(tester);
      expect(reads(), 1);
      await _show(tester, 0);
      expect(reads(), 2);
    });

    tabTest('not on a resume that never left the foreground (a system sheet over the app)', (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await settle(tester);
      expect(reads(), 1);
    });

    tabTest('keeps the rows on screen while it runs, then shows a status changed elsewhere', (tester) async {
      final late = Completer<Object?>();
      api.responses[_tasks] = late.future;
      await _background(tester);
      await _foreground(tester);
      expect(find.text('Alpha'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      late.complete([_task(_alpha, 'Alpha', status: 'done'), _task(_beta, 'Beta')]);
      await settle(tester);
      expect(tutils.taskStatus(row(_alpha)), 'done');
      expect(find.text('Alpha'), findsOneWidget);
    });

    tabTest('once for a show and a resume together', (tester) async {
      final late = Completer<Object?>();
      api.responses[_tasks] = late.future;
      await _show(tester, 1);
      _tab.value = 0;
      await _background(tester);
      await _foreground(tester);
      expect(reads(), 2);
      late.complete(server.values.toList());
      await settle(tester);
      expect(reads(), 2);
    });

    tabTest('once for ten quick tab switches', (tester) async {
      final late = Completer<Object?>();
      api.responses[_tasks] = late.future;
      for (var i = 0; i < 10; i++) {
        _tab.value = 1;
        await tester.pump();
        _tab.value = 0;
        await tester.pump();
      }
      await settle(tester);
      expect(reads(), 2);
      late.complete(server.values.toList());
      await settle(tester);
      expect(reads(), 2);
    });

    tabTest('with no network keeps the rows and shows no error', (tester) async {
      for (final path in [_tasks, _projects, _labels]) {
        api.failures[path] = const SocketException('offline');
      }
      await _background(tester);
      await _foreground(tester);
      // A socket error asks for name resolution first, which gives up after 3 s.
      await tester.pump(const Duration(seconds: 4));
      await settle(tester);
      expect(reads(), 2);
      expect(find.text('Alpha'), findsOneWidget);
      expect(find.text(_couldNotLoad), findsNothing);
    });

    tabTest('drops a task deleted elsewhere while its sheet is open, and the sheet stays usable', (tester) async {
      await tester.tap(find.text('Beta'));
      await settle(tester);
      expect(find.byType(TaskDetailSheet), findsOneWidget);
      server.remove(_beta);
      await _background(tester);
      await _foreground(tester);
      expect(row(_beta), isNull);
      expect(find.byType(TaskDetailSheet), findsOneWidget);
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
      expect(find.byType(TaskDetailSheet), findsNothing);
      expect(find.text('Beta'), findsNothing);
      expect(find.text('Alpha'), findsOneWidget);
    });

    tabTest('a task opened from a push on the way back opens one sheet, which the reload leaves open', (tester) async {
      await _background(tester);
      MainTabsController.instance.openTaskId.value = _alpha;
      await _foreground(tester);
      expect(reads(), 2);
      expect(find.byType(TaskDetailSheet), findsOneWidget);
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
    });

    tabTest('a reload while an edit is being saved ends at the edit, and the load after it reads again', (tester) async {
      final patch = Completer<Object?>(), late = Completer<Object?>();
      api.responses['PATCH $_tasks/$_alpha'] = patch.future;
      final saved = TasksModel.ofTab!.updateTask(_alpha, {'title': 'Alpha two'});
      final listed = api.responses[_tasks];
      api.responses[_tasks] = late.future;
      await _background(tester);
      await _foreground(tester);
      expect(reads(), 2);
      api.responses[_tasks] = listed;
      server[_alpha]!['title'] = 'Alpha two';
      patch.complete(server[_alpha]);
      expect(await saved, isTrue);
      await settle(tester);
      expect(reads(), 3);
      late.complete([_task(_alpha, 'Alpha'), _task(_beta, 'Beta')]);
      await settle(tester);
      expect(find.text('Alpha two'), findsOneWidget);
      expect(find.text('Alpha'), findsNothing);
    });
  });

  group('editing a task sends only what changed', () {
    Future<void> openEditor(WidgetTester tester, String title) async {
      await tester.tap(find.text(title));
      await settle(tester);
      await tester.tap(find.descendant(of: find.byType(TaskDetailSheet), matching: find.byIcon(Icons.edit_outlined)));
      await settle(tester);
      expect(find.text('Edit task'), findsOneWidget);
    }

    Future<void> save(WidgetTester tester) async {
      await tester.tap(find.byIcon(Icons.check_rounded).last);
      await settle(tester);
    }

    tabTest('a new title goes alone, and a status changed while the editor was open stays the server\'s', (tester) async {
      await openEditor(tester, 'Alpha');
      server[_alpha]!['status'] = 'in_progress';
      await tester.enterText(find.widgetWithText(TextField, 'Alpha'), 'Alpha two  ');
      await save(tester);
      expect(patches(_alpha), [
        {'title': 'Alpha two'},
      ]);
      expect(server[_alpha]!['status'], 'in_progress');
      expect(tutils.taskStatus(row(_alpha)), 'in_progress');
      expect(find.text('Alpha two'), findsOneWidget);
    });

    tabTest('saving with nothing changed sends nothing and says nothing failed', (tester) async {
      await openEditor(tester, 'Alpha');
      final requests = api.requests.length;
      await save(tester);
      expect(find.text('Edit task'), findsNothing);
      expect(patches(_alpha), isEmpty);
      expect(api.requests.where((r) => r.startsWith('PATCH')), isEmpty);
      expect(api.requests.length, requests);
      expect(find.text(_saveFailed), findsNothing);
    });

    tabTest('a description stored with trailing spaces and newlines, left alone, is not sent', (tester) async {
      server[_alpha]!['description'] = 'Steps to reproduce  \n\n';
      await _show(tester, 1);
      await _show(tester, 0);
      await openEditor(tester, 'Alpha');
      await save(tester);
      expect(patches(_alpha), isEmpty);
      expect(server[_alpha]!['description'], 'Steps to reproduce  \n\n');
    });

    tabTest('clearing the project sends project_id null', (tester) async {
      await openEditor(tester, 'Alpha');
      await tester.tap(find.text('Rocket').last);
      await settle(tester);
      await tester.tap(find.text('No project').last);
      await settle(tester);
      await save(tester);
      expect(patches(_alpha), [
        {'project_id': null},
      ]);
      expect(tutils.taskProjectId(row(_alpha)), isNull);
    });

    tabTest('a label turned off and on again is not sent', (tester) async {
      await openEditor(tester, 'Alpha');
      await tester.tap(find.text('bug, docs').last);
      await settle(tester);
      await tester.tap(find.text('bug').last);
      await settle(tester);
      await tester.tap(find.text('bug').last);
      await settle(tester);
      Navigator.of(tester.element(find.text('docs').last)).pop();
      await settle(tester);
      await save(tester);
      expect(patches(_alpha), isEmpty);
    });

    tabTest('an editor left open across a resume sends only the field changed', (tester) async {
      await openEditor(tester, 'Alpha');
      server[_alpha]!['priority'] = 'urgent';
      final before = reads();
      await _background(tester);
      await _foreground(tester);
      expect(reads(), before + 1);
      expect(find.text('Edit task'), findsOneWidget);
      await tester.enterText(find.widgetWithText(TextField, 'Alpha'), 'Alpha two');
      await save(tester);
      expect(patches(_alpha), [
        {'title': 'Alpha two'},
      ]);
      expect(tutils.taskPriority(row(_alpha)), 'urgent');
    });
  });

  tabTest('creating a task still sends every field, the defaults too', (tester) async {
    api.responses['POST $_tasks'] = _task(uuid(3), 'Gamma');
    TasksModel.ofTab!.setProjectFilter(_rocket);
    await settle(tester);
    await tester.tap(find.byIcon(Icons.add_rounded).first);
    await settle(tester);
    expect(find.text('New task'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextField, 'What needs to be done?'), 'Gamma');
    await tester.enterText(find.widgetWithText(TextField, 'Add details…'), 'Why');
    await tester.tap(find.byIcon(Icons.check_rounded).last);
    await settle(tester);
    TasksModel.ofTab!.setProjectFilter(null);
    expect(api.bodies['POST $_tasks'], [
      {'title': 'Gamma', 'description': 'Why', 'project_id': _rocket, 'status': 'backlog', 'priority': 'none', 'label_ids': []},
    ]);
  });
}
