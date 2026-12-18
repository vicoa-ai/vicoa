import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/custom_code/utils/reference_items.dart';
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/pages/tasks/task_detail_sheet.dart';
import 'package:vicoa/pages/tasks/tasks_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

final chatA = uuid(1), chatB = uuid(2), item = uuid(3), other = uuid(4);

Map<String, dynamic> task(String id, String title, {String? identifier, String? description, String? parentId}) => {
      'id': id,
      'title': title,
      'identifier': identifier,
      'description': description,
      'parent_task_id': parentId,
      'status': 'todo',
      'priority': 'medium',
      'labels': [],
      'open_questions': [],
      'created_at': '2026-09-01T10:00:00Z',
    };

Map<String, dynamic> automation(String id, String title) => {
      'id': id,
      'title': title,
      'prompt': 'Summarise $title',
      'machine_id': 'm1',
      'directory': '/home/ada/alpha',
      'session_config': {'agent': 'claude'},
      'schedule_kind': 'recurring',
      'frequency': {'kind': 'daily', 'time': '09:00'},
      'timezone': 'UTC',
      'enabled': true,
      'next_run_at': '2099-01-01T09:00:00Z',
    };

Finder sheetOf(String title) => find.descendant(of: find.byType(TaskDetailSheet), matching: find.text(title));

Finder editorOf(String title) => find.widgetWithText(TextField, title);

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  final launched = <Object?>[];
  late FakeVicoaApi api;

  void serveTasks(List<Map<String, dynamic>> tasks) {
    api.responses['/api/v1/tasks'] = tasks;
    for (final t in tasks) {
      api.responses['/api/v1/tasks/${t['id']}'] = t;
    }
  }

  setUp(() {
    launched.clear();
    ReferenceItems.instance.clear();
    api = FakeVicoaApi();
    api.responses.addAll({'/api/v1/projects': [], '/api/v1/task-labels': [], '/api/v1/machines': []});
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(const MethodChannel('plugins.flutter.io/url_launcher'), (call) async {
      launched.add((call.arguments as Map)['url']);
      return true;
    });
    // The automation editor asks the device for its zone before it opens.
    messenger.setMockMethodCallHandler(const MethodChannel('flutter_timezone'), (_) async => {'identifier': 'UTC'});
  });

  void chatTest(
    String name,
    String message,
    Future<void> Function(WidgetTester) body, {
    String? inChatB,
    String initialLocation = '/',
    Widget tabs = const Scaffold(body: Text('tabs')),
    void Function()? serve,
  }) =>
      testWidgets(
        name,
        (tester) => api.run(() async {
          serve?.call();
          await pumpRouter(
            tester,
            linkTestRouter(
              tabs: tabs,
              messageBySessionId: {chatA: message, if (inChatB != null) chatB: inChatB},
              initialLocation: initialLocation,
            ),
          );
          await openChat(tester, chatA);
          await body(tester);
          // Closes the sheet and with it its poll timer.
          await tester.pumpWidget(const SizedBox());
          // Outlasts the idle-close timer `VicoaWsClient` starts when the editor closes.
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  Future<void> back(WidgetTester tester) async {
    appNavigatorKey.currentContext!.pop();
    await settle(tester);
  }

  group('a session link', () {
    chatTest('opens its chat over the one it is in', 'Picked up in [that session](/dashboard/sessions/$chatB).', (tester) async {
      await tapLink(tester, 'that session');
      expect(find.text('chat $chatB'), findsOneWidget);
      expect(launched, isEmpty);
      await back(tester);
      expect(find.text('chat $chatA'), findsOneWidget);
    });

    chatTest('to the session on screen stays there, and back leaves it', 'This is [this session](/dashboard/sessions/$chatA).', (tester) async {
      await tapLink(tester, 'this session');
      expect(find.text('chat $chatA'), findsOneWidget);
      await back(tester);
      expect(find.text('tabs'), findsOneWidget);
    });

    chatTest('to a session further down goes back to it', '[next](/dashboard/sessions/$chatB)', (tester) async {
      await tapLink(tester, 'next');
      await tapLink(tester, 'back there');
      expect(find.text('chat $chatA'), findsOneWidget);
      expect(find.text('chat $chatB', skipOffstage: false), findsNothing);
      await back(tester);
      expect(find.text('tabs'), findsOneWidget);
    }, inChatB: '[back there](/dashboard/sessions/$chatA)');

    chatTest('tapped twice quickly opens one chat', '[next](/dashboard/sessions/$chatB)', (tester) async {
      final link = tester.getCenter(chip('next'));
      await tester.tapAt(link);
      await tester.pump(const Duration(milliseconds: 60));
      await tester.tapAt(link);
      await settle(tester);
      expect(find.text('chat $chatB'), findsOneWidget);
      await back(tester);
      expect(find.text('chat $chatA'), findsOneWidget);
    });
  });

  group('a task link', () {
    const filed = 'Filed [#VIC-42](/dashboard/tasks/00000000-0000-4000-8000-000000000003).';

    chatTest('opens the task over the chat, and closing it returns there', filed, (tester) async {
      await tapLink(tester, 'Alpha');
      expect(sheetOf('Alpha'), findsOneWidget);
      expect(find.text('chat $chatA'), findsOneWidget);
      await back(tester);
      expect(find.byType(TaskDetailSheet), findsNothing);
      expect(find.text('chat $chatA'), findsOneWidget);
      await back(tester);
      expect(find.text('tabs'), findsOneWidget);
    }, serve: () => serveTasks([task(item, 'Alpha', identifier: 'VIC-42')]));

    chatTest('shows the sub-tasks once the board has loaded', filed, (tester) async {
      final board = Completer<Object?>();
      api.responses['/api/v1/tasks'] = board.future;
      await tapLink(tester, 'Alpha');
      expect(sheetOf('Alpha'), findsOneWidget);
      expect(sheetOf('Alpha, part one'), findsNothing);
      board.complete([task(item, 'Alpha'), task(other, 'Alpha, part one', parentId: item)]);
      await settle(tester);
      expect(sheetOf('Alpha, part one'), findsOneWidget);
    }, serve: () => serveTasks([task(item, 'Alpha')]));

    chatTest('to a deleted task says so and stays in the chat', filed, (tester) async {
      await tapLink(tester, 'VIC-42');
      expect(find.text("Couldn't find this task"), findsOneWidget);
      await tester.pump(const Duration(seconds: 2));
      await settle(tester);
      expect(find.text('chat $chatA'), findsOneWidget);
    }, serve: () => serveTasks([]));

    chatTest('does nothing once its chat was left', filed, (tester) async {
      final answer = Completer<Object?>();
      api.responses['/api/v1/tasks/$item'] = answer.future;
      ReferenceItems.instance.clear();
      await tester.tap(chip('VIC-42'));
      await tester.pump(const Duration(milliseconds: 50));
      await back(tester);
      answer.complete(task(item, 'Alpha'));
      await settle(tester);
      expect(find.byType(TaskDetailSheet), findsNothing);
      expect(find.text('tabs'), findsOneWidget);
    }, serve: () => serveTasks([]));

    chatTest('works when the app was opened without its tabs', filed, (tester) async {
      await tapLink(tester, 'Alpha');
      expect(sheetOf('Alpha'), findsOneWidget);
      await back(tester);
      expect(find.text('chat $chatA'), findsOneWidget);
    }, serve: () => serveTasks([task(item, 'Alpha')]), initialLocation: '/start-session');

    chatTest('reads the Tasks tab’s own list, so a change shows there too', filed, (tester) async {
      serveTasks([task(item, 'Alpha, renamed')]);
      await tapLink(tester, 'Alpha');
      await back(tester);
      await back(tester);
      expect(find.descendant(of: find.byType(TasksWidget), matching: find.text('Alpha, renamed')), findsOneWidget);
    }, serve: () => serveTasks([task(item, 'Alpha')]), tabs: const TasksWidget());
  });

  group('a task sheet over a chat', () {
    String toSession(String id) => 'Done in [that session](/dashboard/sessions/$id).';
    const filed = 'Filed [#VIC-42](/dashboard/tasks/00000000-0000-4000-8000-000000000003).';

    chatTest('closes on a link to that same chat', filed, (tester) async {
      await tapLink(tester, 'Alpha');
      await tapLink(tester, 'that session');
      expect(find.byType(TaskDetailSheet), findsNothing);
      expect(find.text('chat $chatA', skipOffstage: false), findsOneWidget);
      await back(tester);
      expect(find.text('tabs'), findsOneWidget);
    }, serve: () => serveTasks([task(item, 'Alpha', description: toSession(chatA))]));

    chatTest('comes back when the user returns from another chat', filed, (tester) async {
      await tapLink(tester, 'Alpha');
      await tapLink(tester, 'that session');
      expect(find.text('chat $chatB'), findsOneWidget);
      await back(tester);
      expect(sheetOf('Alpha'), findsOneWidget);
      await back(tester);
      expect(find.text('chat $chatA'), findsOneWidget);
    }, serve: () => serveTasks([task(item, 'Alpha', description: toSession(chatB))]));

    chatTest('stays closed when a link in that other chat leads back', filed, (tester) async {
      await tapLink(tester, 'Alpha');
      await tapLink(tester, 'that session');
      await tapLink(tester, 'back there');
      expect(find.text('chat $chatA'), findsOneWidget);
      expect(find.byType(TaskDetailSheet), findsNothing);
    }, serve: () => serveTasks([task(item, 'Alpha', description: toSession(chatB))]), inChatB: '[back there](/dashboard/sessions/$chatA)');
  });

  group('an automation link', () {
    const runs = 'Runs as [#nightly](/dashboard/automation?automation=00000000-0000-4000-8000-000000000003).';
    void serveAutomation() => api.responses['/api/v1/automations/$item'] = automation(item, 'Nightly');

    chatTest('opens the editor over the chat, and closing it returns there', runs, (tester) async {
      await tapLink(tester, 'Nightly');
      expect(editorOf('Nightly'), findsOneWidget);
      await back(tester);
      expect(editorOf('Nightly'), findsNothing);
      expect(find.text('chat $chatA'), findsOneWidget);
    }, serve: serveAutomation);

    chatTest('edits the automation as it is now, not as the chip last read it', runs, (tester) async {
      api.responses['/api/v1/automations/$item'] = automation(item, 'Nightly, moved');
      await tapLink(tester, 'Nightly');
      expect(editorOf('Nightly, moved'), findsOneWidget);
    }, serve: serveAutomation);

    chatTest('waits for the live agent catalog, which the form is filled from', runs, (tester) async {
      final catalog = Completer<Object?>();
      api.responses['/api/v1/agent-catalog'] = catalog.future;
      await tapLink(tester, 'Nightly');
      expect(editorOf('Nightly'), findsNothing);
      catalog.complete({'detail': 'unused'});
      await settle(tester);
      expect(editorOf('Nightly'), findsOneWidget);
    }, serve: serveAutomation);

    chatTest('shows the machine it runs on, though no list was loaded before', runs, (tester) async {
      await tapLink(tester, 'Nightly');
      expect(find.text('Ada’s laptop'), findsOneWidget);
    }, serve: () {
      serveAutomation();
      api.responses['/api/v1/machines'] = {
        'machines': [
          {'id': 'm1', 'machine_id': 'm1', 'display_name': 'Ada’s laptop'},
        ],
      };
    });

    chatTest('to a run that is the chat underneath goes back to it', runs, (tester) async {
      await tapLink(tester, 'Nightly');
      final run = find.byIcon(Icons.arrow_outward_rounded);
      await tester.ensureVisible(run);
      await tester.tap(run);
      await settle(tester);
      expect(editorOf('Nightly'), findsNothing);
      expect(find.text('chat $chatA', skipOffstage: false), findsOneWidget);
    }, serve: () {
      serveAutomation();
      api.responses['/api/v1/automations/$item/runs'] = [
        {'id': uuid(9), 'status': 'fired', 'fired_at': '2026-09-01T09:00:00Z', 'agent_instance_id': chatA},
      ];
    });

    chatTest('to a collaborator’s automation says it is not there', runs, (tester) async {
      await tapLink(tester, 'Nightly');
      expect(find.text("Couldn't find this automation"), findsOneWidget);
      expect(editorOf('Nightly'), findsNothing);
    }, serve: () => api.responses['/api/v1/automations/$item'] = {
              ...automation(item, 'Nightly'),
              'machine_id': null,
              'owner': {'type': 'user', 'id': 'grace', 'name': 'Grace'},
            });
  });

  chatTest('an https link still goes to the system', '[docs](https://example.com/dashboard/tasks/$item)', (tester) async {
    await tapLink(tester, 'docs');
    expect(launched, ['https://example.com/dashboard/tasks/$item']);
    expect(find.text('chat $chatA'), findsOneWidget);
  });

  chatTest('a tunnel link still opens the web preview', '[preview](https://alpha.trycloudflare.com/dashboard/tasks/$item)', (tester) async {
    await tapLink(tester, 'preview');
    expect(find.text('preview https://alpha.trycloudflare.com/dashboard/tasks/$item'), findsOneWidget);
    expect(launched, isEmpty);
  });
}
