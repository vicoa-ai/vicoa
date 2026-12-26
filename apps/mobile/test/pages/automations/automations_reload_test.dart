import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/custom_code/utils/automation_utils.dart' as autils;
import 'package:vicoa/pages/automations/automations_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

const _automations = '/api/v1/automations';
const _machines = '/api/v1/machines';
const _projects = '/api/v1/projects';
const _noMatch = 'No automations match these filters';

final nightly = uuid(1), weekly = uuid(2);

Map<String, dynamic> automation(String id, String title, {bool enabled = true, String? projectId}) => {
      'id': id,
      'title': title,
      'prompt': 'Summarise $title',
      'machine_id': 'm1',
      'directory': '/home/ada/alpha',
      'session_config': {'agent': 'claude'},
      'schedule_kind': 'recurring',
      'frequency': {'kind': 'daily', 'time': '09:00'},
      'timezone': 'UTC',
      'enabled': enabled,
      'next_run_at': '2099-01-01T09:00:00Z',
      'project_id': projectId,
    };

const _machine = {'id': 'm1', 'name': 'alpha'};
const _alpha = {'id': 'p-1', 'name': 'Alpha project'};

final _tab = ValueNotifier<int>(0);

class _FakeShell extends StatelessWidget {
  const _FakeShell();

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<int>(
        valueListenable: _tab,
        builder: (_, index, __) => IndexedStack(
          index: index,
          children: const [AutomationsWidget(), Scaffold(body: Text('other tab'))],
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

Future<void> _openFilter(WidgetTester tester) async {
  await tester.tap(find.byIcon(Icons.filter_list_rounded));
  await settle(tester);
}

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  late FakeVicoaApi api;

  setUp(() {
    api = FakeVicoaApi();
    _tab.value = 0;
    api.responses.addAll({
      _automations: [automation(nightly, 'Nightly')],
      _machines: {'machines': [_machine]},
      _projects: [_alpha],
    });
  });

  void tabTest(String name, Future<void> Function(WidgetTester) body, {void Function()? before}) => testWidgets(
        name,
        (tester) => api.run(() async {
          before?.call();
          await pumpRouter(tester, linkTestRouter(tabs: const _FakeShell()));
          await body(tester);
          await tester.pumpWidget(const SizedBox());
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  int reads() => api.getsOf(_automations);

  group('reloads', () {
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

    tabTest('keeps the rows on screen while it runs, then shows the new ones', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      api.responses[_automations] = late.future;
      await _show(tester, 1);
      await _show(tester, 0);
      expect(find.text('Nightly'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      late.complete([automation(nightly, 'Nightly'), automation(weekly, 'Weekly')]);
      await settle(tester);
      expect(find.text('Weekly'), findsOneWidget);
    });

    tabTest('ten quick switches while a read is out send no more reads', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      api.responses[_automations] = late.future;
      for (var i = 0; i < 10; i++) {
        _tab.value = 1;
        await tester.pump();
        _tab.value = 0;
        await tester.pump();
      }
      await settle(tester);
      expect(reads(), 2);
      late.complete([automation(nightly, 'Nightly')]);
      await settle(tester);
      expect(reads(), 2);
    });
  });

  group('a failed read', () {
    tabTest(
      'of machines keeps the "new" button',
      (tester) async {
        expect(find.text('New Automation'), findsOneWidget);
        api.failures[_machines] = 500;
        await _show(tester, 1);
        await _show(tester, 0);
        expect(api.getsOf(_machines), 2);
        expect(find.text('New Automation'), findsOneWidget);
      },
      before: () => api.responses[_automations] = <Map<String, dynamic>>[],
    );

    tabTest('of projects keeps the filter\'s project options', (tester) async {
      api.failures[_projects] = 500;
      await _show(tester, 1);
      await _show(tester, 0);
      expect(api.getsOf(_projects), 2);
      await _openFilter(tester);
      expect(find.text('Alpha project'), findsOneWidget);
    });

    tabTest('with no network keeps the rows and shows no error', (tester) async {
      for (final path in [_automations, _machines, _projects]) {
        api.failures[path] = const SocketException('offline');
      }
      await _background(tester);
      await _foreground(tester);
      // A socket error asks for name resolution first, which gives up after 3 s.
      await tester.pump(const Duration(seconds: 4));
      await settle(tester);
      expect(reads(), 2);
      expect(find.text('Nightly'), findsOneWidget);
      expect(find.text("Couldn't load automations"), findsNothing);
    });
  });

  group('the filter panel', () {
    testWidgets('opened during the first load gets the projects when they arrive', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      api.responses[_projects] = late.future;
      await api.run(() async {
        await pumpRouter(tester, linkTestRouter(tabs: const _FakeShell()));
        await _openFilter(tester);
        expect(find.text('Alpha project'), findsNothing);
        late.complete([_alpha]);
        await settle(tester);
        expect(find.text('Alpha project'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 2));
      });
    });

    tabTest('a filter that matches nothing says so, and its button clears the filters', (tester) async {
      await _openFilter(tester);
      await tester.tap(find.text('Paused'));
      await settle(tester);
      await tester.tapAt(const Offset(20, 500));
      await settle(tester);
      expect(find.text(_noMatch), findsOneWidget);
      expect(find.text('No automations yet'), findsNothing);

      await tester.tap(find.text('Clear filters'));
      await settle(tester);
      expect(find.text('Nightly'), findsOneWidget);
      expect(find.text(_noMatch), findsNothing);
      final model = AutomationsModel.ofTab!;
      expect(model.filter, 'all');
      expect(model.projectFilter, isNull);
      expect(model.isFiltered, isFalse);
    });
  });

  group('an edit made while a read is out', () {
    tabTest('a pause is not undone by the older answer', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      api.responses[_automations] = late.future;
      await _background(tester);
      await _foreground(tester);
      expect(reads(), 2);

      api.responses['PATCH $_automations/$nightly'] = automation(nightly, 'Nightly', enabled: false);
      final model = AutomationsModel.ofTab!;
      await model.toggleEnabled(model.automationById(nightly));
      await settle(tester);
      expect(autils.automationEnabled(model.automationById(nightly)), isFalse);

      late.complete([automation(nightly, 'Nightly')]);
      await settle(tester);
      expect(autils.automationEnabled(model.automationById(nightly)), isFalse);
    });

    tabTest('a pause whose request is still out is not undone either', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      final patch = Completer<Map<String, dynamic>>();
      api.responses[_automations] = late.future;
      api.responses['PATCH $_automations/$nightly'] = patch.future;
      await _background(tester);
      await _foreground(tester);
      expect(reads(), 2);

      final model = AutomationsModel.ofTab!;
      final toggled = model.toggleEnabled(model.automationById(nightly));
      late.complete([automation(nightly, 'Nightly')]);
      await settle(tester);
      expect(autils.automationEnabled(model.automationById(nightly)), isFalse);

      patch.complete(automation(nightly, 'Nightly', enabled: false));
      expect(await toggled, isTrue);
      await settle(tester);
      expect(autils.automationEnabled(model.automationById(nightly)), isFalse);
    });

    tabTest('a delete is not undone by the older answer', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      api.responses[_automations] = late.future;
      await _show(tester, 1);
      await _show(tester, 0);

      api.responses['DELETE $_automations/$nightly'] = {'ok': true};
      final model = AutomationsModel.ofTab!;
      expect(await model.deleteAutomation(nightly), isTrue);
      late.complete([automation(nightly, 'Nightly'), automation(weekly, 'Weekly')]);
      await settle(tester);
      expect(find.text('Nightly'), findsNothing);
      expect(find.text('Weekly'), findsOneWidget);
    });

    tabTest('one created here is not dropped by the older answer', (tester) async {
      final late = Completer<List<Map<String, dynamic>>>();
      api.responses[_automations] = late.future;
      await _show(tester, 1);
      await _show(tester, 0);
      expect(reads(), 2);

      api.responses['POST $_automations'] = automation(weekly, 'Weekly');
      final model = AutomationsModel.ofTab!;
      expect(await model.createAutomation({'title': 'Weekly'}), isNotNull);
      late.complete([automation(nightly, 'Nightly')]);
      await settle(tester);
      expect(find.text('Weekly'), findsOneWidget);
      expect(find.text('Nightly'), findsOneWidget);
    });

    tabTest('a failed pause comes back as it was', (tester) async {
      api.failures['PATCH $_automations/$nightly'] = 500;
      final model = AutomationsModel.ofTab!;
      expect(await model.toggleEnabled(model.automationById(nightly)), isFalse);
      await settle(tester);
      expect(autils.automationEnabled(model.automationById(nightly)), isTrue);
    });
  });
}
