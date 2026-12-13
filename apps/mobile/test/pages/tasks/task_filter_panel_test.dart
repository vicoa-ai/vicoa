// Spec for the Labels section of the Tasks filter panel.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/utils/task_utils.dart' as tutils;
import 'package:vicoa/flutter_flow/debug_util.dart' show kEnableDebugLogging;
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/tasks/task_filter_panel.dart';
import 'package:vicoa/pages/tasks/tasks_model.dart';

Map<String, dynamic> _label(String id, String name) => {'id': id, 'name': name, 'color': '#3b82f6'};

final _bug = _label('l-bug', 'bug');
final _docs = _label('l-docs', 'docs');
final _ui = _label('l-ui', 'UI');

Future<TasksModel> _pumpTasksWithPanelOpen(WidgetTester tester, {required List<dynamic> labels, required List<dynamic> tasks}) async {
  final model = TasksModel()
    ..restoreSavedView()
    ..labels = labels
    ..tasks = tasks;
  final anchor = GlobalKey();
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: StatefulBuilder(
      builder: (context, setState) => Scaffold(
        appBar: AppBar(actions: [
          SizedBox(
            key: anchor,
            child: IconButton(
              icon: const Icon(Icons.filter_list_rounded),
              onPressed: () => showTaskFilterPanel(
                context: context,
                model: model,
                onStateChanged: () => setState(() {}),
                anchorKey: anchor,
              ),
            ),
          ),
        ]),
        body: Column(children: [
          for (final t in model.filteredTasks) Text('task:${tutils.taskId(t)}'),
        ]),
      ),
    ),
  ));
  await tester.tap(find.byIcon(Icons.filter_list_rounded));
  await tester.pumpAndSettle();
  return model;
}

List<String> _shownTasks(WidgetTester tester) => tester
    .widgetList<Text>(find.textContaining('task:'))
    .map((t) => t.data!.substring('task:'.length))
    .toList();

Finder _labelRow(String name) => find.ancestor(of: find.text(name), matching: find.byType(InkWell)).first;

void main() {
  setUpAll(() {
    GoogleFonts.config.allowRuntimeFetching = false;
    // Saving a filter logs the app state on a 1 s debounce timer, which would
    // still be pending when the test ends.
    kEnableDebugLogging = false;
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await FFAppState().initializePersistedState();
  });

  testWidgets('the panel shows Labels, and ticking labels narrows the list', (tester) async {
    final model = await _pumpTasksWithPanelOpen(tester, labels: [_bug, _docs], tasks: [
      {'id': 't1', 'labels': [_bug]},
      {'id': 't2', 'labels': [_docs]},
      {'id': 't3', 'labels': [_ui]},
      {'id': 't4', 'labels': []},
    ]);

    // The section title, and the Display toggle of the same name.
    expect(find.text('Labels'), findsNWidgets(2));
    for (final name in ['bug', 'docs', 'UI']) {
      expect(find.text(name), findsOneWidget, reason: name);
    }
    expect(find.text('No labels yet'), findsNothing);
    expect(_shownTasks(tester), ['t1', 't2', 't3', 't4']);

    await tester.tap(_labelRow('UI'));
    await tester.pumpAndSettle();
    expect(_shownTasks(tester), ['t3']);
    expect(find.descendant(of: _labelRow('UI'), matching: find.byIcon(Icons.check_rounded)), findsOneWidget);
    expect(model.isFiltered, isTrue);

    await tester.tap(_labelRow('bug'));
    await tester.pumpAndSettle();
    expect(_shownTasks(tester), ['t1', 't3']);

    await tester.tap(_labelRow('UI'));
    await tester.tap(_labelRow('bug'));
    await tester.pumpAndSettle();
    expect(_shownTasks(tester), ['t1', 't2', 't3', 't4']);
    expect(find.descendant(of: _labelRow('bug'), matching: find.byIcon(Icons.check_rounded)), findsNothing);
    expect(model.isFiltered, isFalse);
  });

  testWidgets('with no labels the section says so', (tester) async {
    await _pumpTasksWithPanelOpen(tester, labels: [], tasks: [
      {'id': 't1', 'labels': []},
    ]);
    expect(find.text('No labels yet'), findsOneWidget);
    expect(_shownTasks(tester), ['t1']);
  });
}
