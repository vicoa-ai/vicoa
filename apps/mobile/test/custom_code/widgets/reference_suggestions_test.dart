import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

import 'package:vicoa/custom_code/utils/composer_references.dart';
import 'package:vicoa/custom_code/widgets/reference_chip_controller.dart';
import 'package:vicoa/custom_code/widgets/reference_suggestions.dart';
import 'package:vicoa/l10n/app_localizations.dart';

const _items = [
  ReferenceCandidate(
    kind: 'session',
    id: 's-1',
    label: 'Investigate slow invoice search',
    token: 'investigate-slow-invoice-search',
    meta: '/home/ada/lighthouse',
  ),
  ReferenceCandidate(
    kind: 'task',
    id: '33333333-3333-4333-8333-333333333333',
    label: 'Fix flaky checkout test',
    token: 'LIG-1',
    meta: 'Lighthouse',
    project: {'id': 'p-1', 'name': 'Lighthouse'},
    identifier: 'LIG-1',
    status: 'todo',
  ),
  ReferenceCandidate(
    kind: 'automation',
    id: 'a-1',
    label: 'Weekly dependency audit',
    token: 'weekly-dependency-audit',
  ),
];

class _Composer with ComposerReferenceMixin {
  final controller = ReferenceChipController();

  @override
  ReferenceChipController get referenceTextController => controller;
  @override
  VoidCallback? get referenceOnStateChanged => null;
  @override
  Future<List<ReferenceCandidate>> fetchReferenceCandidates(String query) async => _items;
  @override
  Future<ComposerReference?> fetchReferenceDetail(String kind, String id) async => null;
}

Future<void> _pump(WidgetTester tester, Widget child) async {
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(body: Column(mainAxisSize: MainAxisSize.min, children: [child])),
  ));
  await tester.pump();
}

void main() {
  setUpAll(() {
    GoogleFonts.config.allowRuntimeFetching = false;
  });

  testWidgets('groups rows under a heading per kind', (tester) async {
    final composer = _Composer()
      ..showReferenceSuggestions = true
      ..referenceCandidates = _items;
    await _pump(tester, ReferenceSuggestions(mixin: composer));

    expect(find.text('Sessions'), findsOneWidget);
    expect(find.text('Tasks'), findsOneWidget);
    expect(find.text('Automations'), findsOneWidget);
    expect(find.text('Fix flaky checkout test'), findsOneWidget);
    // The task's key, with the "#" it types.
    expect(find.text('#LIG-1'), findsOneWidget);
    expect(find.text('Lighthouse'), findsOneWidget);
  });

  testWidgets('a tap puts a chip in place of the query', (tester) async {
    final composer = _Composer()
      ..showReferenceSuggestions = true
      ..referenceCandidates = _items;
    composer.controller.value = const TextEditingValue(
      text: 'look at #fix',
      selection: TextSelection.collapsed(offset: 12),
    );
    await _pump(tester, ReferenceSuggestions(mixin: composer));

    await tester.tap(find.text('Fix flaky checkout test'));
    expect(composer.controller.text, 'look at $kChipChar ');
    expect(composer.controller.markdown, 'look at [#LIG-1](/dashboard/tasks/33333333-3333-4333-8333-333333333333) ');
    expect(composer.pendingReferences.single.id, '33333333-3333-4333-8333-333333333333');
  });

  testWidgets('says when it is searching or found nothing', (tester) async {
    final composer = _Composer()
      ..showReferenceSuggestions = true
      ..isLoadingReferences = true;
    await _pump(tester, ReferenceSuggestions(mixin: composer));
    expect(find.text('Searching…'), findsOneWidget);

    composer.isLoadingReferences = false;
    await _pump(tester, ReferenceSuggestions(mixin: composer));
    expect(find.text('No sessions, tasks or automations match'), findsOneWidget);
  });

  testWidgets('renders nothing while closed', (tester) async {
    final composer = _Composer()..referenceCandidates = _items;
    await _pump(tester, ReferenceSuggestions(mixin: composer));
    expect(find.text('Sessions'), findsNothing);
  });
}
