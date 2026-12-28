import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/components/agent_model_picker/agent_model_picker.dart';
import 'package:vicoa/components/agent_model_picker/agent_picker_data.dart';
import 'package:vicoa/l10n/app_localizations.dart';

const _low = PickerEffort(id: 'low', label: 'Low');
const _high = PickerEffort(id: 'high', label: 'High');

const _claude = PickerAgent(
  id: 'claude',
  label: 'Claude Code',
  models: [PickerModel(id: 'opus', label: 'Opus'), PickerModel(id: 'haiku', label: 'Haiku')],
  model: 'opus',
  efforts: [_high, _low],
  effort: 'high',
);
const _codex = PickerAgent(id: 'codex', label: 'Codex', models: [PickerModel(id: 'gpt', label: 'GPT')], model: 'gpt');
const _ownModel = PickerAgent(id: 'mine', label: 'Mine');

const _reviewer = {'id': 'p1', 'name': 'Reviewer', 'agent': 'claude', 'team_id': null};
const _triage = {'id': 'p2', 'name': 'Triage', 'agent': 'codex', 'team_id': 't1'};

ModeChoice _permission(String selected, ValueChanged<String> onPick) => ModeChoice(
      label: 'Permission',
      modes: [
        CatalogEnumEntry(id: 'default', label: 'Ask every time'),
        CatalogEnumEntry(id: 'acceptEdits', label: 'Accept edits'),
        CatalogEnumEntry(id: 'plan', label: 'Plan'),
        CatalogEnumEntry(id: 'bypassPermissions', label: 'Bypass permissions'),
      ],
      selected: selected,
      onPick: onPick,
    );

/// Opens the picker on [data], read again whenever [data] changes.
Future<void> _open(WidgetTester tester, ValueNotifier<AgentPickerData?> data) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  addTearDown(data.dispose);
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(body: Builder(builder: (context) => TextButton(onPressed: () => showAgentModelPicker(context, read: () => data.value, changes: data), child: const Text('open')))),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

/// Picks [option] from the menu of the row named [setting].
Future<void> _choose(WidgetTester tester, String setting, String option) async {
  await tester.tap(find.text(setting));
  await tester.pumpAndSettle();
  await tester.tap(find.text(option));
  await tester.pumpAndSettle();
}

Finder _tab(String label) => find.bySemanticsLabel(label);

void main() {
  testWidgets('picks a model, an effort and an agent, and stays open', (tester) async {
    final picks = <RunPick>[];
    final data = ValueNotifier<AgentPickerData?>(null);
    data.value = AgentPickerData(current: _claude, agents: const [_claude, _codex], onPick: picks.add);
    await _open(tester, data);

    await tester.tap(find.text('Haiku'));
    await _choose(tester, 'Effort', 'Low');
    await tester.tap(_tab('Codex'));
    await tester.pumpAndSettle();
    expect(picks, [
      (agentId: 'claude', model: 'haiku', effort: null),
      (agentId: 'claude', model: null, effort: 'low'),
      (agentId: 'codex', model: null, effort: null),
    ]);
    expect(find.text('Haiku'), findsOneWidget);
  });

  testWidgets('follows what it reads, and closes the efforts for a model without any', (tester) async {
    final data = ValueNotifier<AgentPickerData?>(AgentPickerData(current: _claude, agents: const [_claude, _codex], onPick: (_) {}));
    await _open(tester, data);
    expect(find.text('Effort'), findsOneWidget);

    data.value = AgentPickerData(current: _codex, agents: const [_claude, _codex], onPick: (_) {});
    await tester.pumpAndSettle();
    expect(find.text('GPT'), findsOneWidget);
    expect(find.text('Haiku'), findsNothing);
    expect(find.text('Effort'), findsNothing);
  });

  testWidgets('says so when an agent picks its own model', (tester) async {
    await _open(tester, ValueNotifier(AgentPickerData(current: _ownModel, agents: const [_ownModel], onPick: (_) {})));
    expect(find.text('Picks its own model'), findsOneWidget);
  });

  testWidgets('finds models of every agent', (tester) async {
    final picks = <RunPick>[];
    await _open(tester, ValueNotifier(AgentPickerData(current: _claude, agents: const [_claude, _codex], onPick: picks.add)));
    await tester.tap(find.byIcon(Icons.search_rounded));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'gp');
    await tester.pumpAndSettle();
    expect(find.text('Opus'), findsNothing);
    await tester.tap(find.text('GPT'));
    await tester.pumpAndSettle();
    expect(picks, [(agentId: 'codex', model: 'gpt', effort: null)]);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('a mode is picked from its own menu, and shown in its row', (tester) async {
    final modes = <String>[];
    final data = ValueNotifier<AgentPickerData?>(null);
    AgentPickerData on(String mode) => AgentPickerData(
          current: _claude,
          agents: const [_claude],
          onPick: (_) {},
          mode: _permission(mode, (picked) {
            modes.add(picked);
            data.value = on(picked);
          }),
        );
    data.value = on('default');
    await _open(tester, data);
    expect(find.text('Ask every time'), findsOneWidget);

    await _choose(tester, 'Permission', 'Plan');
    expect(modes, ['plan']);
    expect(find.text('Plan'), findsOneWidget);
    expect(find.text('Ask every time'), findsNothing);
  });

  testWidgets('leaving a menu, or picking what is already on, changes nothing', (tester) async {
    final picks = <Object>[];
    await _open(tester, ValueNotifier(AgentPickerData(current: _claude, agents: const [_claude], onPick: picks.add, mode: _permission('plan', picks.add))));
    await tester.tap(find.text('Permission'));
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(10, 10));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Effort'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('High').last);
    await tester.pumpAndSettle();
    expect(picks, isEmpty);
    expect(find.text('Opus'), findsOneWidget);
  });

  testWidgets('the rows make way for the search', (tester) async {
    await _open(tester, ValueNotifier(AgentPickerData(current: _claude, agents: const [_claude], onPick: (_) {}, mode: _permission('plan', (_) {}))));
    await tester.tap(find.byIcon(Icons.search_rounded));
    await tester.pumpAndSettle();
    expect(find.text('Effort'), findsNothing);
    expect(find.text('Permission'), findsNothing);
  });

  testWidgets('can only be looked at without onPick, and says why', (tester) async {
    await _open(tester, ValueNotifier(const AgentPickerData(current: _claude, agents: [_claude, _codex], note: 'Resume the session first')));
    expect(find.text('Resume the session first'), findsOneWidget);
    await tester.tap(find.text('Effort'));
    await tester.pumpAndSettle();
    expect(find.text('Low'), findsNothing);
    await tester.tap(find.byIcon(Icons.search_rounded));
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsNothing);
  });

  group('saved agents', () {
    AgentPickerData withSaved(List<Map<dynamic, dynamic>?> picked, {Map<dynamic, dynamic>? selected, String? Function(Map<dynamic, dynamic>)? blockedReason}) => AgentPickerData(
          current: _claude,
          agents: const [_claude, _codex],
          onPick: (_) {},
          saved: SavedAgentChoice(profiles: const [_triage, _reviewer], selected: selected, onPick: picked.add, teamNames: const {'t1': 'Acme'}, blockedReason: blockedReason),
        );

    testWidgets("are the user's own first, then each team's", (tester) async {
      final picked = <Map<dynamic, dynamic>?>[];
      await _open(tester, ValueNotifier(withSaved(picked)));
      expect(find.text('Reviewer'), findsNothing);
      await tester.tap(find.byIcon(Icons.smart_toy_outlined));
      await tester.pumpAndSettle();
      final tops = [for (final label in ['My agents', 'None', 'Reviewer', 'Acme', 'Triage']) tester.getTopLeft(find.text(label)).dy];
      expect(tops, orderedEquals([...tops]..sort()));
      await tester.tap(find.text('Reviewer'));
      expect(picked, [_reviewer]);
    });

    testWidgets('open on the one in use, without a model beside it', (tester) async {
      final picked = <Map<dynamic, dynamic>?>[];
      await _open(tester, ValueNotifier(withSaved(picked, selected: _reviewer)));
      expect(find.text('Reviewer'), findsOneWidget);
      expect(find.text('Opus'), findsNothing);
      expect(find.text('Effort'), findsNothing);
      await tester.tap(find.text('None'));
      expect(picked, [null]);
    });

    testWidgets("can't be picked when blocked", (tester) async {
      final picked = <Map<dynamic, dynamic>?>[];
      await _open(tester, ValueNotifier(withSaved(picked, blockedReason: (profile) => profile['id'] == 'p1' ? 'Update required' : null)));
      await tester.tap(find.byIcon(Icons.smart_toy_outlined));
      await tester.pumpAndSettle();
      expect(find.text('Update required'), findsOneWidget);
      await tester.tap(find.text('Reviewer'));
      expect(picked, isEmpty);
    });
  });
}
