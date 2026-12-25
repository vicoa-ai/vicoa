import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/backend/push_notifications/notification_navigation.dart';
import 'package:vicoa/backend/push_notifications/notification_tap_gate.dart';
import 'package:vicoa/custom_code/utils/reference_items.dart';
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/index.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';
import 'package:vicoa/pages/tasks/task_detail_sheet.dart';

import '../support/fake_vicoa_api.dart';
import '../support/in_app_link_harness.dart';

const _tasksPath = '/api/v1/tasks';
const _notFound = "Couldn't find this task";
const afterLaunch = '/', afterSignInOrTap = '/home';

final alpha = uuid(1), beta = uuid(2), gone = uuid(3), chat = uuid(90);

Map<String, dynamic> task(String id, String title) => {
      'id': id,
      'title': title,
      'description': null,
      'status': 'todo',
      'priority': 'medium',
      'labels': [],
      'open_questions': [],
      'created_at': '2026-09-01T10:00:00Z',
    };

Finder sheetOf(String title) => find.descendant(of: find.byType(TaskDetailSheet), matching: find.text(title));

/// Stands in for `MainTabsWidget`: Home first, the Tasks tab built only once it
/// is asked for.
class FakeShell extends StatefulWidget {
  const FakeShell({super.key, this.tasksLoaded = false});

  final bool tasksLoaded;

  @override
  State<FakeShell> createState() => _FakeShellState();
}

class _FakeShellState extends State<FakeShell> {
  final _tabs = MainTabsController.instance;
  late final Set<int> _built = {0, if (widget.tasksLoaded) 1};
  int _index = 0;

  @override
  void initState() {
    super.initState();
    _tabs.requestedTab.addListener(_onTabRequested);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _onTabRequested();
      _tabs.shellMounts.value++;
    });
  }

  @override
  void dispose() {
    _tabs.requestedTab.removeListener(_onTabRequested);
    super.dispose();
  }

  void _onTabRequested() {
    final requested = _tabs.requestedTab.value;
    if (!mounted || requested < 0 || requested > 1) return;
    _tabs.requestedTab.value = -1;
    setState(() {
      _built.add(requested);
      _index = requested;
    });
  }

  @override
  Widget build(BuildContext context) => IndexedStack(
        index: _index,
        children: [const Text('home tab'), if (_built.contains(1)) const TasksWidget() else const SizedBox.shrink()],
      );
}

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  final tabs = MainTabsController.instance;
  late FakeVicoaApi api;

  setUp(() {
    api = FakeVicoaApi();
    ReferenceItems.instance.clear();
    api.responses.addAll({'/api/v1/projects': [], '/api/v1/task-labels': []});
    final tasks = [task(alpha, 'Alpha'), task(beta, 'Beta')];
    api.responses[_tasksPath] = tasks;
    for (final t in tasks) {
      api.responses['$_tasksPath/${t['id']}'] = t;
    }
    tabs.openTaskId.value = null;
    tabs.requestedTab.value = -1;
  });

  void tapTest(
    String name,
    Future<void> Function(WidgetTester) body, {
    String initialLocation = afterLaunch,
    bool tasksLoaded = false,
    String chatText = '',
    bool pump = true,
  }) =>
      testWidgets(
        name,
        (tester) => api.run(() async {
          final router = linkTestRouter(
            tabs: FakeShell(tasksLoaded: tasksLoaded),
            tabsTakeRequests: true,
            initialLocation: initialLocation,
            messageBySessionId: {chat: chatText},
          );
          if (pump) await pumpRouter(tester, router);
          await body(tester);
          // Closes the sheet and with it its poll timer.
          await tester.pumpWidget(const SizedBox());
          // Outlasts the idle-close timer `VicoaWsClient` starts when an editor closes.
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  Future<void> tapTask(WidgetTester tester, String id, {String type = 'task_assigned'}) async {
    navigateFromNotification({'type': type, 'taskId': id});
    await settle(tester);
  }

  void expectOnlySheet(String title) {
    expect(find.byType(TaskDetailSheet), findsOneWidget);
    expect(sheetOf(title), findsOneWidget);
    expect(find.byType(TasksWidget, skipOffstage: false), findsOneWidget, reason: 'the sheet must belong to the tabs that stay');
  }

  group('a task notification tapped', () {
    tapTest('with a chat open, just after a launch, closes the chat and opens the task', (tester) async {
      await openChat(tester, chat);
      await tapTask(tester, alpha);
      expect(find.text('chat $chat'), findsNothing);
      expectOnlySheet('Alpha');
    });

    tapTest('with a chat open, after an earlier tap, closes the chat and opens the task', (tester) async {
      await openChat(tester, chat);
      await tapTask(tester, alpha, type: 'task_question');
      expect(find.text('chat $chat'), findsNothing);
      expectOnlySheet('Alpha');
    }, initialLocation: afterSignInOrTap, tasksLoaded: true);

    tapTest(
      'with a task sheet open over a chat closes both and opens the task',
      (tester) async {
        await openChat(tester, chat);
        await tapLink(tester, 'Beta');
        expect(sheetOf('Beta'), findsOneWidget);
        await tapTask(tester, alpha, type: 'task_mentioned');
        expect(find.text('chat $chat'), findsNothing);
        expectOnlySheet('Alpha');
      },
      initialLocation: afterSignInOrTap,
      tasksLoaded: true,
      chatText: 'Filed [#VIC-43](/dashboard/tasks/$beta).',
    );

    tapTest('with nothing open, just after a launch, opens the task', (tester) async {
      await tapTask(tester, alpha);
      expectOnlySheet('Alpha');
    }, tasksLoaded: true);

    tapTest('with nothing open, after an earlier tap, opens the task', (tester) async {
      await tapTask(tester, alpha);
      expectOnlySheet('Alpha');
    }, initialLocation: afterSignInOrTap);

    tapTest('on a page that is not over the tabs goes to them and opens the task', (tester) async {
      expect(find.text('start session'), findsOneWidget);
      await tapTask(tester, alpha);
      expectOnlySheet('Alpha');
    }, initialLocation: StartSessionWidget.routePath);

    tapTest('over the sheet an earlier one opened shows only the new task', (tester) async {
      await tapTask(tester, alpha);
      expectOnlySheet('Alpha');
      await tapTask(tester, beta);
      expectOnlySheet('Beta');
    }, initialLocation: afterSignInOrTap, tasksLoaded: true);

    tapTest('for a task that is gone says so, and the next tap still opens', (tester) async {
      await openChat(tester, chat);
      await tapTask(tester, gone);
      expect(find.text(_notFound), findsOneWidget);
      expect(find.byType(TaskDetailSheet), findsNothing);
      await tester.pump(const Duration(seconds: 2));
      await settle(tester);

      await tapTask(tester, alpha);
      expectOnlySheet('Alpha');
    }, initialLocation: afterSignInOrTap);

    tapTest('before the tabs exist opens the task once they do', (tester) async {
      final mountsBefore = tabs.shellMounts.value;
      final gate = NotificationTapGate(
        isReady: () => tabs.shellMounts.value > mountsBefore && appNavigatorKey.currentContext != null,
        deliver: navigateFromNotification,
      );
      tabs.shellMounts.addListener(gate.retry);
      addTearDown(() => tabs.shellMounts.removeListener(gate.retry));

      gate.handle({'type': 'task_assigned', 'taskId': alpha});
      expect(gate.hasPending, isTrue);
      await pumpRouter(tester, linkTestRouter(tabs: const FakeShell(), tabsTakeRequests: true));
      await settle(tester);
      expect(gate.hasPending, isFalse);
      expectOnlySheet('Alpha');
    }, pump: false);
  });

  tapTest('a session notification tapped with a task sheet open opens its chat', (tester) async {
    await tapTask(tester, alpha);
    navigateFromNotification({'type': 'new_question', 'instance_id': chat});
    await settle(tester);
    expect(find.text('chat $chat'), findsOneWidget);
  }, initialLocation: afterSignInOrTap);
}
