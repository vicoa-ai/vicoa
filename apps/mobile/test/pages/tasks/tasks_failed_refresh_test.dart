import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';
import 'package:vicoa/pages/tasks/task_detail_sheet.dart';
import 'package:vicoa/pages/tasks/tasks_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

const _tasksPath = '/api/v1/tasks';
const _projectsPath = '/api/v1/projects';
const _labelsPath = '/api/v1/task-labels';
const _empty = 'No tasks yet';
const _couldNotLoad = "Couldn't load tasks";

final _alpha = uuid(1), _beta = uuid(2), _project = uuid(11), _bug = uuid(21);

Map<String, dynamic> _task(String id, String title) => {
      'id': id,
      'title': title,
      'description': null,
      'status': 'todo',
      'priority': 'medium',
      'project_id': _project,
      'labels': [
        {'id': _bug, 'name': 'bug', 'color': '#ec4899'},
      ],
      'open_questions': [],
      'created_at': '2026-09-01T10:00:00Z',
    };

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  late FakeVicoaApi api;

  void serve(List<Map<String, dynamic>> tasks) {
    api.responses[_tasksPath] = tasks;
    for (final t in tasks) {
      api.responses['$_tasksPath/${t['id']}'] = t;
    }
  }

  setUp(() {
    api = FakeVicoaApi();
    serve([_task(_alpha, 'Alpha'), _task(_beta, 'Beta')]);
    api.responses.addAll({
      '/api/v1/auth/me': {'id': 'ada'},
      _projectsPath: [
        {'id': _project, 'name': 'Rocket'},
      ],
      _labelsPath: [
        {'id': _bug, 'name': 'bug', 'color': '#ec4899'},
        {'id': uuid(22), 'name': 'docs', 'color': '#3b82f6'},
      ],
    });
    MainTabsController.instance.openTaskId.value = null;
  });

  void tabTest(String name, Future<void> Function(WidgetTester) body) => testWidgets(
        name,
        (tester) => api.run(() async {
          await pumpRouter(tester, linkTestRouter(tabs: const TasksWidget()));
          await body(tester);
          TasksModel.ofTab?.setProjectFilter(null);
          await tester.pumpWidget(const SizedBox());
          // Outlasts the idle-close timer `VicoaWsClient` starts when a sheet closes.
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  Future<void> reload(WidgetTester tester) async {
    unawaited(TasksModel.ofTab!.load());
    await settle(tester);
  }

  /// A new Tasks tab, as after signing out and in.
  Future<void> reopen(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await pumpRouter(tester, linkTestRouter(tabs: const TasksWidget()));
  }

  void expectRows({List<String> shown = const ['Alpha', 'Beta'], List<String> gone = const []}) {
    for (final title in shown) {
      expect(find.text(title), findsOneWidget);
    }
    for (final title in [...gone, _empty, _couldNotLoad]) {
      expect(find.text(title), findsNothing);
    }
  }

  for (final (name, failure) in [('answers 500', 500), ('loses its connection', http.ClientException('Connection refused'))]) {
    tabTest('closing a task keeps the rows when the reload $name', (tester) async {
      MainTabsController.instance.showTask(_alpha);
      await settle(tester);
      expect(find.byType(TaskDetailSheet), findsOneWidget);
      api.failures[_tasksPath] = failure;
      final loads = api.getsOf(_tasksPath);
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
      expect(api.getsOf(_tasksPath), loads + 1);
      expectRows();
    });

    tabTest('a first load that $name says so, and Retry shows the list', (tester) async {
      api.failures[_tasksPath] = failure;
      await reopen(tester);
      expect(find.text(_couldNotLoad), findsOneWidget);
      expect(find.text(_empty), findsNothing);
      api.failures.clear();
      await tester.tap(find.text('Retry'));
      await settle(tester);
      expectRows();
    });
  }

  tabTest('a request that never answers leaves the rows alone, also once it times out', (tester) async {
    api.responses[_tasksPath] = Completer<Object?>().future;
    await reload(tester);
    expectRows();
    expect(find.byType(CircularProgressIndicator), findsNothing);
    await tester.pump(const Duration(seconds: 60));
    await settle(tester);
    expectRows();
  });

  tabTest('an empty answer empties the list, and a failed reload after it changes nothing', (tester) async {
    serve([]);
    await reload(tester);
    expect(find.text(_empty), findsOneWidget);
    expect(find.text('Alpha'), findsNothing);
    api.failures[_tasksPath] = 500;
    await reload(tester);
    expect(find.text(_empty), findsOneWidget);
    expect(find.text(_couldNotLoad), findsNothing);
  });

  group('when only the projects fail', () {
    tabTest('the cards and the filter keep them', (tester) async {
      TasksModel.ofTab!.setProjectFilter(_project);
      api.failures[_projectsPath] = 500;
      await reload(tester);
      expect(find.text('Rocket'), findsNWidgets(2));
      expect(TasksModel.ofTab!.projectFilter, _project);
      await tester.tap(find.byIcon(Icons.filter_list_rounded));
      await settle(tester);
      expect(find.text('Rocket'), findsNWidgets(3));
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
    });

    tabTest('on a first load, a remembered project filter stays', (tester) async {
      TasksModel.ofTab!.setProjectFilter(_project);
      api.failures[_projectsPath] = 500;
      await reopen(tester);
      expect(TasksModel.ofTab!.projectFilter, _project);
      expectRows();
    });
  });

  tabTest('a project filter is dropped when the last project is gone', (tester) async {
    TasksModel.ofTab!.setProjectFilter(_project);
    api.responses[_projectsPath] = [];
    await reload(tester);
    expect(TasksModel.ofTab!.projectFilter, isNull);
    expectRows();
  });

  tabTest('when only the labels fail, the cards and the filter keep them', (tester) async {
    api.failures[_labelsPath] = 500;
    await reload(tester);
    expect(find.text('bug'), findsNWidgets(2));
    await tester.tap(find.byIcon(Icons.filter_list_rounded));
    await settle(tester);
    expect(find.text('docs'), findsOneWidget);
    appNavigatorKey.currentContext!.pop();
    await settle(tester);
  });

  tabTest('nothing of the last account shows when the next one cannot load', (tester) async {
    api.failures.addAll({_tasksPath: 500, _projectsPath: 500, _labelsPath: 500});
    await reopen(tester);
    expect(find.text(_couldNotLoad), findsOneWidget);
    expect(find.text('Alpha'), findsNothing);
    expect(TasksModel.ofTab!.projects, isEmpty);
    expect(TasksModel.ofTab!.labels, isEmpty);
  });

  group('an edited task', () {
    final renamed = _task(_alpha, 'Alpha two');

    tabTest('shows the edit when the reload after it fails', (tester) async {
      api.responses['PATCH $_tasksPath/$_alpha'] = renamed;
      api.failures[_tasksPath] = 500;
      unawaited(TasksModel.ofTab!.updateTask(_alpha, {'title': 'Alpha two'}));
      await settle(tester);
      expectRows(shown: ['Alpha two', 'Beta'], gone: ['Alpha']);
    });

    tabTest('keeps the edit when a reload that began before it answers late', (tester) async {
      final late = Completer<Object?>();
      final before = api.responses[_tasksPath];
      api.responses[_tasksPath] = late.future;
      await reload(tester);
      api.responses['PATCH $_tasksPath/$_alpha'] = renamed;
      api.failures[_tasksPath] = 500;
      unawaited(TasksModel.ofTab!.updateTask(_alpha, {'title': 'Alpha two'}));
      await settle(tester);
      late.complete(before);
      await settle(tester);
      expectRows(shown: ['Alpha two', 'Beta'], gone: ['Alpha']);
    });

    Future<void> tapEdit(WidgetTester tester) async {
      await tester.tap(find.descendant(of: find.byType(TaskDetailSheet), matching: find.byIcon(Icons.edit_outlined)));
      await settle(tester);
    }

    tabTest('opens in the editor as the sheet read it, not as its older row', (tester) async {
      api.responses['$_tasksPath/$_alpha'] = {...renamed, 'description': 'Written elsewhere'};
      api.failures[_tasksPath] = 500;
      await tester.tap(find.text('Alpha'));
      await settle(tester);
      await tapEdit(tester);
      expect(find.widgetWithText(TextField, 'Alpha two'), findsOneWidget);
      expect(find.widgetWithText(TextField, 'Written elsewhere'), findsOneWidget);
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
    });

    tabTest('is the one on the sheet, also when the sheet before it answers late', (tester) async {
      final late = Completer<Object?>(), later = Completer<Object?>();
      api.responses['$_tasksPath/$_alpha'] = late.future;
      api.responses['$_tasksPath/$_beta'] = later.future;
      await tester.tap(find.text('Alpha'));
      await settle(tester);
      tester.state<NavigatorState>(find.byType(Navigator).first).pop('open:$_beta');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));
      late.complete(_task(_alpha, 'Alpha'));
      await settle(tester);
      await tapEdit(tester);
      expect(find.widgetWithText(TextField, 'Beta'), findsOneWidget);
      later.complete(_task(_beta, 'Beta'));
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
    });
  });

  group('a deleted task', () {
    tabTest('stays gone when the reload fails', (tester) async {
      api.failures[_tasksPath] = 500;
      unawaited(TasksModel.ofTab!.deleteTask(_alpha));
      await settle(tester);
      expectRows(shown: ['Beta'], gone: ['Alpha']);
    });

    tabTest('is not brought back by a reload that began before', (tester) async {
      final late = Completer<Object?>();
      final before = api.responses[_tasksPath];
      api.responses[_tasksPath] = late.future;
      await reload(tester);
      api.failures[_tasksPath] = 500;
      unawaited(TasksModel.ofTab!.deleteTask(_alpha));
      await settle(tester);
      late.complete(before);
      await settle(tester);
      expectRows(shown: ['Beta'], gone: ['Alpha']);
    });

    tabTest('is not brought back by a reload that runs before the server has deleted it', (tester) async {
      final deleted = Completer<Object?>();
      api.responses['DELETE $_tasksPath/$_alpha'] = deleted.future;
      unawaited(TasksModel.ofTab!.deleteTask(_alpha));
      await settle(tester);
      await reload(tester);
      expectRows(shown: ['Beta'], gone: ['Alpha']);
      api.failures[_tasksPath] = 500;
      deleted.complete({});
      await settle(tester);
      expectRows(shown: ['Beta'], gone: ['Alpha']);
    });

    tabTest('that was the last one leaves the empty screen', (tester) async {
      serve([_task(_alpha, 'Alpha')]);
      await reload(tester);
      serve([]);
      unawaited(TasksModel.ofTab!.deleteTask(_alpha));
      await settle(tester);
      expect(find.text(_empty), findsOneWidget);
    });
  });

  group('a created task', () {
    final gamma = _task(uuid(3), 'Gamma');

    Future<void> create(WidgetTester tester) async {
      api.responses['POST $_tasksPath'] = gamma;
      unawaited(TasksModel.ofTab!.createTask({'title': 'Gamma'}));
      await settle(tester);
    }

    tabTest('joins the rows when the reload fails', (tester) async {
      api.failures[_tasksPath] = 500;
      await create(tester);
      expectRows(shown: ['Alpha', 'Beta', 'Gamma']);
    });

    tabTest('is the only row when the others were deleted elsewhere', (tester) async {
      serve([]);
      await create(tester);
      expectRows(shown: ['Gamma'], gone: ['Alpha', 'Beta']);
    });
  });
}
