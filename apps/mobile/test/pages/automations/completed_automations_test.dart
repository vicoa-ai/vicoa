import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:intl/intl.dart';
import 'package:vicoa/custom_code/utils/automation_utils.dart' as autils;
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/automations/automation_actions_sheet.dart';
import 'package:vicoa/pages/automations/automation_card.dart';
import 'package:vicoa/pages/automations/automation_l10n.dart';
import 'package:vicoa/pages/automations/automations_model.dart';

const _future = '2099-01-01T09:00:00Z';
const _ranAt = '2026-12-01T09:30:00Z';

Map<String, dynamic> _automation(
  String id, {
  String kind = 'once',
  bool enabled = false,
  String? nextRunAt,
  String? lastRunAt,
  String? lastRunStatus,
}) =>
    {
      'id': id,
      'title': 'Automation $id',
      'schedule_kind': kind,
      'enabled': enabled,
      'next_run_at': nextRunAt,
      'last_run_at': lastRunAt,
      'last_run_status': lastRunStatus,
      'timezone': 'UTC',
      if (kind == 'recurring') 'frequency': {'kind': 'daily', 'time': '09:00'},
    };

Widget _app(Widget home) => MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: home,
    );

String _ranAtLabel() {
  final at = DateTime.parse(_ranAt).toLocal();
  return '${DateFormat.MMMd('en').format(at)}, ${DateFormat.jm('en').format(at)}';
}

class _Taps {
  int toggles = 0;
  int opens = 0;
  int actions = 0;
}

Future<_Taps> _pumpCard(WidgetTester tester, Map<String, dynamic> a) async {
  final taps = _Taps();
  await tester.pumpWidget(_app(Scaffold(
    body: AutomationCard(
      automation: a,
      isBusy: false,
      onTap: () => taps.opens++,
      onToggleEnabled: () => taps.toggles++,
      onShowActions: () => taps.actions++,
    ),
  )));
  await tester.pumpAndSettle();
  return taps;
}

/// Opens the ⋯ sheet for [a]; the returned list gets the action once one is tapped.
Future<List<AutomationAction?>> _openSheet(
    WidgetTester tester, Map<String, dynamic> a) async {
  final picked = <AutomationAction?>[];
  await tester.pumpWidget(_app(Scaffold(
    body: Builder(
      builder: (context) => ElevatedButton(
        onPressed: () async => picked.add(
            await showAutomationActionsSheet(context: context, automation: a)),
        child: const Text('open'),
      ),
    ),
  )));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  return picked;
}

void main() {
  setUpAll(() {
    GoogleFonts.config.allowRuntimeFetching = false;
  });

  group('the completed summary line', () {
    testWidgets('says how the run went, with its time when known',
        (tester) async {
      late BuildContext ctx;
      await tester.pumpWidget(_app(Builder(builder: (c) {
        ctx = c;
        return const SizedBox();
      })));
      String line(String? status, {bool withTime = true}) =>
          summarizeCompletedAutomation(
              ctx,
              _automation('a',
                  lastRunStatus: status, lastRunAt: withTime ? _ranAt : null));

      final when = _ranAtLabel();
      expect(line('fired'), 'Once · ran $when');
      expect(line(null), 'Once · ran $when');
      expect(line('failed'), 'Once · failed $when');
      expect(line('missed_offline'), 'Once · missed, machine offline $when');
      expect(line('skipped'), 'Once · skipped $when');

      expect(line(null, withTime: false), 'Once · completed');
      expect(line('fired', withTime: false), 'Once · completed');
      expect(line('failed', withTime: false), 'Once · failed');
      expect(line('missed_offline', withTime: false),
          'Once · missed, machine offline');
      expect(line('skipped', withTime: false), 'Once · skipped');
    });
  });

  group('a completed row', () {
    testWidgets('shows a check and how the run went, not Paused',
        (tester) async {
      await _pumpCard(
          tester, _automation('a', lastRunStatus: 'fired', lastRunAt: _ranAt));
      expect(tester.takeException(), isNull);
      expect(find.byIcon(Icons.check_circle_outline_rounded), findsOneWidget);
      expect(find.byIcon(Icons.error_outline_rounded), findsNothing);
      expect(find.text('Once · ran ${_ranAtLabel()}'), findsOneWidget);
      expect(find.text('Paused'), findsNothing);
      expect(find.byIcon(Icons.pause_circle_outline_rounded), findsNothing);
      // Dimmed like a paused one.
      final title = tester.widget<Text>(find.text('Automation a'));
      final summary =
          tester.widget<Text>(find.text('Once · ran ${_ranAtLabel()}'));
      expect(title.style?.color, summary.style?.color);
    });

    testWidgets('shows an alert when the run failed or was missed offline',
        (tester) async {
      for (final status in ['failed', 'missed_offline']) {
        await _pumpCard(
            tester, _automation('a', lastRunStatus: status, lastRunAt: _ranAt));
        expect(find.byIcon(Icons.error_outline_rounded), findsOneWidget,
            reason: status);
        expect(find.byIcon(Icons.check_circle_outline_rounded), findsNothing,
            reason: status);
        expect(find.text('Paused'), findsNothing, reason: status);
      }
    });

    testWidgets('one an older app resumed reads the same', (tester) async {
      await _pumpCard(tester, _automation('a', enabled: true));
      expect(find.byIcon(Icons.check_circle_outline_rounded), findsOneWidget);
      expect(find.byIcon(Icons.circle_outlined), findsNothing);
      expect(find.text('Once · completed'), findsOneWidget);
    });

    testWidgets('tapping its glyph sends no pause or resume', (tester) async {
      final taps = await _pumpCard(
          tester, _automation('a', lastRunStatus: 'fired', lastRunAt: _ranAt));
      await tester.tap(find.byIcon(Icons.check_circle_outline_rounded));
      await tester.pumpAndSettle();
      expect(taps.toggles, 0);
      expect(taps.opens, 1);
    });

    testWidgets('a paused row still shows Paused and its glyph toggles',
        (tester) async {
      final taps = await _pumpCard(
          tester, _automation('p', kind: 'recurring', enabled: false));
      expect(find.text('Paused'), findsOneWidget);
      await tester.tap(find.byIcon(Icons.pause_circle_outline_rounded));
      await tester.pumpAndSettle();
      expect(taps.toggles, 1);
    });
  });

  group('the ⋯ sheet', () {
    testWidgets('offers Reschedule for a completed row, not Pause or Resume',
        (tester) async {
      final picked = await _openSheet(tester, _automation('a'));
      expect(find.text('Run now'), findsOneWidget);
      expect(find.text('Reschedule'), findsOneWidget);
      expect(find.text('Delete'), findsOneWidget);
      expect(find.text('Resume'), findsNothing);
      expect(find.text('Pause'), findsNothing);
      await tester.tap(find.text('Reschedule'));
      await tester.pumpAndSettle();
      expect(picked, [AutomationAction.reschedule]);
    });

    testWidgets('keeps Pause for an active row', (tester) async {
      await _openSheet(
          tester, _automation('a', enabled: true, nextRunAt: _future));
      expect(find.text('Pause'), findsOneWidget);
      expect(find.text('Reschedule'), findsNothing);
    });

    testWidgets('keeps Resume for a paused row', (tester) async {
      await _openSheet(tester, _automation('b', kind: 'recurring'));
      expect(find.text('Resume'), findsOneWidget);
      expect(find.text('Reschedule'), findsNothing);
    });
  });

  group('the status filter', () {
    final rows = [
      _automation('done', lastRunStatus: 'fired', lastRunAt: _ranAt),
      _automation('active', enabled: true, nextRunAt: _future),
      _automation('resumed', enabled: true),
      _automation('paused', kind: 'recurring'),
      _automation('failed', lastRunStatus: 'failed', lastRunAt: _ranAt),
      _automation('daily', kind: 'recurring', enabled: true),
    ];
    List<String> shown(String filter) => (AutomationsModel()
          ..automations = rows
          ..filter = filter)
        .filteredAutomations
        .map(autils.automationId)
        .toList();

    test('Completed lists only completed rows', () {
      expect(shown('completed'), ['done', 'resumed', 'failed']);
    });

    test('Active and Paused list none of them', () {
      expect(shown('active'), ['active', 'daily']);
      expect(shown('paused'), ['paused']);
    });

    test('All puts completed rows after the live ones', () {
      expect(shown('all'),
          ['active', 'paused', 'daily', 'done', 'resumed', 'failed']);
    });
  });
}
