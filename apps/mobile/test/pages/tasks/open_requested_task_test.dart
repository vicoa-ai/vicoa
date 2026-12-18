import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/custom_code/utils/reference_items.dart';
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';
import 'package:vicoa/pages/tasks/task_detail_sheet.dart';
import 'package:vicoa/pages/tasks/tasks_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

const _tasksPath = '/api/v1/tasks';
const _notFound = "Couldn't find this task";

final alpha = uuid(1), beta = uuid(2), chat = uuid(90);

Map<String, dynamic> task(String id, String title, {String? description}) => {
      'id': id,
      'title': title,
      'description': description,
      'status': 'todo',
      'priority': 'medium',
      'labels': [],
      'open_questions': [],
      'created_at': '2026-09-01T10:00:00Z',
    };

Finder sheetOf(String title) => find.descendant(of: find.byType(TaskDetailSheet), matching: find.text(title));

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  final tabs = MainTabsController.instance;
  late FakeVicoaApi api;

  void serve(List<Map<String, dynamic>> tasks) {
    api.responses[_tasksPath] = tasks;
    for (final t in tasks) {
      api.responses['$_tasksPath/${t['id']}'] = t;
    }
  }

  setUp(() {
    api = FakeVicoaApi();
    ReferenceItems.instance.clear();
    api.responses.addAll({'/api/v1/projects': [], '/api/v1/task-labels': []});
    tabs.openTaskId.value = null;
    tabs.openAutomationId.value = null;
  });

  void tabTest(String name, List<Map<String, dynamic>> tasks, Future<void> Function(WidgetTester) body, {String chatText = ''}) => testWidgets(
        name,
        (tester) => api.run(() async {
          serve(tasks);
          await pumpRouter(tester, linkTestRouter(tabs: const TasksWidget(), messageBySessionId: {chat: chatText}));
          await body(tester);
          // Closes the sheet and with it its poll timer.
          await tester.pumpWidget(const SizedBox());
          // Outlasts the idle-close timer `VicoaWsClient` starts when an editor closes.
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  Future<void> request(WidgetTester tester, String id) async {
    tabs.showTask(id);
    await settle(tester);
  }

  group('a requested task', () {
    tabTest('in the loaded list opens without a reload', [task(alpha, 'Alpha')], (tester) async {
      final loads = api.getsOf(_tasksPath);
      tabs.showTask(alpha);
      await tester.pump();
      await tester.pump();
      expect(sheetOf('Alpha'), findsOneWidget);
      expect(api.getsOf(_tasksPath), loads);
    });

    tabTest('created after the list loaded opens after one reload', [task(alpha, 'Alpha')], (tester) async {
      final loads = api.getsOf(_tasksPath);
      serve([task(alpha, 'Alpha'), task(beta, 'Beta')]);
      await request(tester, beta);
      expect(sheetOf('Beta'), findsOneWidget);
      expect(api.getsOf(_tasksPath), loads + 1);
    });

    tabTest('that does not exist says so, and the next request still opens', [task(alpha, 'Alpha')], (tester) async {
      await request(tester, beta);
      expect(find.text(_notFound), findsOneWidget);
      expect(find.byType(TaskDetailSheet), findsNothing);
      await tester.pump(const Duration(seconds: 2));
      await settle(tester);
      expect(find.text(_notFound), findsNothing);

      await request(tester, alpha);
      expect(sheetOf('Alpha'), findsOneWidget);
    });

    tabTest('opens while an earlier requested one is still open', [task(alpha, 'Alpha'), task(beta, 'Beta')], (tester) async {
      await request(tester, alpha);
      await request(tester, beta);
      expect(sheetOf('Beta'), findsOneWidget);
    });

    tabTest(
      'opened by two quick taps on its link stays open',
      [task(alpha, 'Alpha')],
      (tester) async {
        await openChat(tester, chat);
        final link = tester.getCenter(chip('Alpha'));
        await tester.tapAt(link);
        // In frames, so the sheet has started to slide in by the second tap.
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 15));
        }
        expect(find.byType(TaskDetailSheet), findsOneWidget);
        await tester.tapAt(link);
        await settle(tester);
        expect(sheetOf('Alpha'), findsOneWidget);
      },
      chatText: '[#VIC-42](/dashboard/tasks/$alpha)',
    );

    tabTest('replaces an earlier one that is still being looked up', [task(alpha, 'Alpha')], (tester) async {
      serve([task(alpha, 'Alpha'), task(beta, 'Beta')]);
      tabs.showTask(beta);
      await request(tester, alpha);
      expect(sheetOf('Alpha'), findsOneWidget);
      expect(sheetOf('Beta'), findsNothing);
    });
  });

  group('a link in a task sheet', () {
    tabTest('moves the sheet to the linked task', [
      task(alpha, 'Alpha', description: 'See [the other one](/dashboard/tasks/$beta).'),
      task(beta, 'Beta'),
    ], (tester) async {
      await request(tester, alpha);
      await tapLink(tester, 'Beta');
      expect(find.byType(TaskDetailSheet), findsOneWidget);
      expect(sheetOf('Beta'), findsOneWidget);
    });

    tabTest('to the task it is in leaves the sheet alone', [task(alpha, 'Alpha', description: 'This is [this one](/dashboard/tasks/$alpha).')], (tester) async {
      await request(tester, alpha);
      final sheet = tester.state(find.byType(TaskDetailSheet));
      await tapLink(tester, 'Alpha');
      expect(tester.state(find.byType(TaskDetailSheet)), same(sheet));
    });

    tabTest('to a task that does not exist says so over the same sheet', [task(alpha, 'Alpha', description: 'See [the lost one](/dashboard/tasks/$beta).')],
        (tester) async {
      await request(tester, alpha);
      await tapLink(tester, 'the lost one');
      expect(sheetOf('Alpha'), findsOneWidget);
      expect(find.text(_notFound), findsOneWidget);
      await tester.pump(const Duration(seconds: 2));
      await settle(tester);
      expect(find.text(_notFound), findsNothing);
      expect(sheetOf('Alpha'), findsOneWidget);
    });

    tabTest(
        'to a session opens its chat, and back returns to the task', [task(alpha, 'Alpha', description: 'Done in [that session](/dashboard/sessions/$chat).')],
        (tester) async {
      await request(tester, alpha);
      await tapLink(tester, 'that session');
      expect(find.text('chat $chat'), findsOneWidget);
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
      expect(sheetOf('Alpha'), findsOneWidget);
    });

    tabTest('to an automation opens its editor over the sheet, keeping the comment being written',
        [task(alpha, 'Alpha', description: 'From [#nightly](/dashboard/automation?automation=$beta).')], (tester) async {
      api.responses['/api/v1/automations/$beta'] = {'id': beta, 'title': 'Nightly', 'session_config': {'agent': 'claude'}};
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(const MethodChannel('flutter_timezone'), (_) async => {'identifier': 'UTC'});
      await request(tester, alpha);
      await tester.enterText(find.byType(TextField), 'Half a thought');
      await tapLink(tester, 'Nightly');
      expect(find.widgetWithText(TextField, 'Nightly'), findsOneWidget);
      appNavigatorKey.currentContext!.pop();
      await settle(tester);
      expect(sheetOf('Alpha'), findsOneWidget);
      expect(find.text('Half a thought'), findsOneWidget);
    });
  });

  group('a chat opened from a task sheet', () {
    tabTest(
      'shows another linked task over itself, and Back goes through both',
      [task(alpha, 'Alpha', description: 'Done in [that session](/dashboard/sessions/$chat).'), task(beta, 'Beta')],
      (tester) async {
        await request(tester, alpha);
        await tapLink(tester, 'that session');
        await tapLink(tester, 'Beta');
        expect(sheetOf('Beta'), findsOneWidget);
        appNavigatorKey.currentContext!.pop();
        await settle(tester);
        expect(find.byType(TaskDetailSheet), findsNothing);
        expect(find.text('chat $chat'), findsOneWidget);
        appNavigatorKey.currentContext!.pop();
        await settle(tester);
        expect(sheetOf('Alpha'), findsOneWidget);
      },
      chatText: 'Filed [#VIC-43](/dashboard/tasks/$beta).',
    );
  });
}
