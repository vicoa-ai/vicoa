import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/utils/automation_schedule_filter.dart';
import 'package:vicoa/custom_code/utils/automation_sort.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/automations/automation_filter_panel.dart';
import 'package:vicoa/pages/automations/automations_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

Map<String, dynamic> _automation(
  String id, {
  Map<String, dynamic>? frequency,
  bool enabled = true,
  String? nextRunAt = '2099-01-01T09:00:00Z',
  String createdAt = '2026-10-01T00:00:00Z',
  String? projectId,
}) =>
    {
      'id': id,
      'title': 'row:$id',
      'prompt': 'p',
      'schedule_kind': frequency == null ? 'once' : 'recurring',
      'frequency': frequency,
      'timezone': 'UTC',
      'enabled': enabled,
      'next_run_at': nextRunAt,
      'created_at': createdAt,
      'project_id': projectId,
    };

const _daily = {'kind': 'daily', 'time': '09:00'};
const _hourly = {'kind': 'hourly', 'minute': 0};

final _rows = [
  _automation('once', nextRunAt: '2099-01-03T09:00:00Z', projectId: 'p-1'),
  _automation('daily',
      frequency: _daily, nextRunAt: '2099-01-02T09:00:00Z', projectId: 'p-1'),
  _automation('paused', frequency: _daily, enabled: false, projectId: 'p-2'),
  _automation('hourly', frequency: _hourly, projectId: 'p-2'),
];

const _scheduleLabels = [
  'Once',
  'Recurring',
  'Minutely',
  'Hourly',
  'Daily',
  'Weekly',
  'Monthly',
  'Custom',
];

List<String> _shown(WidgetTester tester) => tester
    .widgetList<Text>(find.textContaining('row:'))
    .map((t) => t.data!.substring('row:'.length))
    .toList();

Future<void> _pick(WidgetTester tester, String label) async {
  await tester.ensureVisible(find.text(label));
  await tester.pumpAndSettle();
  await tester.tap(find.text(label));
  await tester.pumpAndSettle();
}

bool _checked(String label) => find
    .descendant(
      of: find.ancestor(of: find.text(label), matching: find.byType(Row)).first,
      matching: find.byIcon(Icons.check_rounded),
    )
    .evaluate()
    .isNotEmpty;

Future<AutomationsModel> _openPanel(
  WidgetTester tester, {
  List<dynamic> projects = const [],
}) async {
  final model = AutomationsModel()
    ..restoreSavedSort()
    ..automations = _rows
    ..projects = projects;
  final anchor = GlobalKey();
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: StatefulBuilder(builder: (context, setState) {
      model.setNotify(() => setState(() {}));
      return Scaffold(
        appBar: AppBar(actions: [
          IconButton(
            key: anchor,
            icon: const Icon(Icons.filter_list_rounded),
            onPressed: () => showAutomationFilterPanel(
                context: context, model: model, anchorKey: anchor),
          ),
        ]),
        body: Column(children: [
          for (final a in model.filteredAutomations)
            Text((a as Map)['title'] as String),
        ]),
      );
    }),
  ));
  await tester.tap(find.byIcon(Icons.filter_list_rounded));
  await tester.pumpAndSettle();
  return model;
}

Future<void> _relaunch() async {
  final saved = FFAppState().prefs.getString('ff_userPreferences');
  SharedPreferences.setMockInitialValues(
      {if (saved != null) 'ff_userPreferences': saved});
  await FFAppState().initializePersistedState();
}

AutomationSort _savedSort() => (AutomationsModel()..restoreSavedSort()).sort;

void main() {
  setUpAll(() async {
    GoogleFonts.config.allowRuntimeFetching = false;
    await signInForTests();
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await FFAppState().initializePersistedState();
  });

  group('Schedule', () {
    testWidgets('offers only the cadences the rows have', (tester) async {
      await _openPanel(tester);
      expect([
        for (final l in _scheduleLabels)
          if (find.text(l).evaluate().isNotEmpty) l,
      ], ['Once', 'Recurring', 'Hourly', 'Daily']);
    });

    testWidgets('offers those of the picked project only', (tester) async {
      await _openPanel(tester, projects: [
        {'id': 'p-1', 'name': 'alpha'},
        {'id': 'p-2', 'name': 'beta'},
      ]);
      await _pick(tester, 'alpha');
      expect(find.text('Hourly'), findsNothing);
      expect(find.text('Daily'), findsOneWidget);
    });

    testWidgets('narrows the list together with Project and Status',
        (tester) async {
      final model = await _openPanel(tester, projects: [
        {'id': 'p-1', 'name': 'alpha'},
        {'id': 'p-2', 'name': 'beta'},
      ]);
      expect(_shown(tester), ['once', 'daily', 'paused', 'hourly']);
      expect(model.isFiltered, isFalse);

      await _pick(tester, 'Daily');
      expect(_shown(tester), ['daily', 'paused']);
      expect(_checked('Daily'), isTrue);
      expect(model.isFiltered, isTrue);

      await _pick(tester, 'beta');
      expect(_shown(tester), ['paused']);
      await _pick(tester, 'Active');
      expect(_shown(tester), isEmpty);
      await _pick(tester, 'Recurring');
      expect(_shown(tester), ['hourly']);
    });

    testWidgets('a pick whose last row went stays, and can be cleared',
        (tester) async {
      final model = await _openPanel(tester);
      await _pick(tester, 'Hourly');
      expect(_shown(tester), ['hourly']);

      model.automations =
          _rows.where((a) => a['id'] != 'hourly').toList();
      await tester.tapAt(const Offset(10, 590));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.filter_list_rounded));
      await tester.pumpAndSettle();
      expect(_checked('Hourly'), isTrue);

      await _pick(tester, 'Recurring');
      expect(find.text('Hourly'), findsNothing);
      expect(_shown(tester), ['daily', 'paused']);
    });

    test('is not saved', () async {
      final before = FFAppState().prefs.getString('ff_userPreferences');
      AutomationsModel().setScheduleFilter(ScheduleFilter.daily);
      expect(FFAppState().prefs.getString('ff_userPreferences'), before);
    });
  });

  group('Sort', () {
    testWidgets('orders the list, and a second tap turns it around',
        (tester) async {
      final model = await _openPanel(tester);
      expect(_checked('Manual'), isTrue);
      expect(find.byIcon(Icons.arrow_upward_rounded), findsNothing);

      await _pick(tester, 'Next run');
      expect(_shown(tester), ['hourly', 'daily', 'once', 'paused']);
      expect(model.isFiltered, isFalse, reason: 'a sort hides no rows');
      expect(_checked('Next run'), isTrue);
      expect(find.bySemanticsLabel(RegExp('Ascending')), findsOneWidget);

      await _pick(tester, 'Next run');
      expect(_shown(tester), ['once', 'daily', 'hourly', 'paused']);
      expect(find.bySemanticsLabel(RegExp('Descending')), findsOneWidget);

      await _pick(tester, 'Manual');
      expect(_shown(tester), ['once', 'daily', 'paused', 'hourly']);
      expect(find.byIcon(Icons.arrow_downward_rounded), findsNothing);
    });

    test('is there after a restart', () async {
      AutomationsModel()
        ..pickSort(AutomationSortField.createdDate)
        ..pickSort(AutomationSortField.createdDate);
      await _relaunch();
      expect(_savedSort().field, AutomationSortField.createdDate);
      expect(_savedSort().descending, isTrue);
    });

    test('one that cannot be read is Manual, and the other settings stay',
        () async {
      for (final saved in [
        'junk',
        7,
        {'sortBy': 'title'},
        ['next_run_at'],
      ]) {
        SharedPreferences.setMockInitialValues({
          'ff_userPreferences':
              jsonEncode({'automationsSort': saved, 'tasksProjectFilter': 'p-1'}),
        });
        await FFAppState().initializePersistedState();
        expect(_savedSort().field, AutomationSortField.manual, reason: '$saved');
        expect(FFAppState().userPreferences.tasksProjectFilter, 'p-1');
      }
    });
  });

  for (final size in const [Size(320, 568), Size(568, 320)]) {
    testWidgets('every option can be reached at ${size.width}x${size.height}',
        (tester) async {
      tester.view
        ..physicalSize = size
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final model = await _openPanel(
        tester,
        projects: [
          for (var i = 0; i < 20; i++) {'id': 'p-$i', 'name': 'project $i'},
        ],
      );
      final panel = find.byType(SingleChildScrollView);
      await tester.drag(panel, const Offset(0, -3000));
      await tester.pumpAndSettle();
      expect(tester.getRect(find.text('Created date')).bottom,
          lessThan(size.height));
      await tester.tap(find.text('Created date'));
      await tester.pumpAndSettle();
      expect(model.sort.field, AutomationSortField.createdDate);
    });
  }

  testWidgets('the tab opens in the saved order and tints a narrowed list',
      (tester) async {
    final api = FakeVicoaApi();
    api.responses.addAll({
      '/api/v1/projects': [],
      '/api/v1/machines': [],
      '/api/v1/automations': _rows,
    });
    FFAppState().updateUserPreferences((p) => p
      ..automationsSort =
          const AutomationSort(field: AutomationSortField.nextRun).toJson());

    await api.run(() async {
      await pumpRouter(
          tester, linkTestRouter(tabs: const AutomationsWidget(), messageBySessionId: {}));
      await settle(tester);
      expect(_shown(tester), ['hourly', 'daily', 'once', 'paused']);

      Color? tint() =>
          IconTheme.of(tester.element(find.byIcon(Icons.filter_list_rounded)))
              .color;
      final plain = tint();
      await tester.tap(find.byIcon(Icons.filter_list_rounded));
      await tester.pumpAndSettle();
      await _pick(tester, 'Daily');
      expect(_shown(tester), ['daily', 'paused']);
      expect(tint(), isNot(plain));
      await _pick(tester, 'Recurring');
      expect(_shown(tester), ['hourly', 'daily', 'paused']);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 2));
    });
  });
}
