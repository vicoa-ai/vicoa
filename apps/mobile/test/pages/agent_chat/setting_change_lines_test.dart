import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/custom_code/utils/run_with.dart';
import 'package:vicoa/custom_code/utils/setting_changes.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/agent_chat/components/setting_change_lines.dart';

final _catalog = AgentCatalog.fromJson({
  'version': 'test',
  'agents': [
    {
      'id': 'claude',
      'label': 'Claude Code',
      'models': [
        {'id': 'opus', 'label': 'Opus'},
        {'id': 'haiku', 'label': 'Haiku'},
      ],
      'thinking_efforts': [
        {'id': 'low', 'label': 'Low'},
        {'id': 'high', 'label': 'High'},
      ],
      'permission_modes': [
        {'id': 'auto', 'label': 'Auto'},
        {'id': 'plan', 'label': 'Plan'},
      ],
    },
    {
      'id': 'codex',
      'label': 'Codex',
      'models': [
        {'id': 'gpt', 'label': 'GPT'},
      ],
    },
  ],
});

Future<List<String>> _shown(WidgetTester tester, RunSettings from, RunSettings to, {bool starting = false}) async {
  tester.view
    ..physicalSize = const Size(390, 844)
    ..devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(
      body: SettingChangeLines(change: SettingChange(from: from, to: to), agentId: 'claude', starting: starting, agentOf: (id) => _catalog.agentById(id ?? '')),
    ),
  ));
  expect(tester.takeException(), isNull);
  return [for (final text in tester.widgetList<Text>(find.byType(Text))) text.data!];
}

void main() {
  testWidgets('another agent: what each one runs with, across the chat', (tester) async {
    const from = RunSettings(agent: 'claude', model: 'opus', effort: 'high');
    const to = RunSettings(agent: 'codex', model: 'gpt');
    expect(await _shown(tester, from, to, starting: true), ['Opus High', 'Starting']);
    await _shown(tester, from, to);
    await tester.pumpAndSettle();
    expect([for (final text in tester.widgetList<Text>(find.byType(Text))) text.data], ['Opus High', 'GPT']);
    expect(find.byType(Divider), findsNWidgets(2));
  });

  testWidgets('another model names the effort only when that changed too', (tester) async {
    expect(await _shown(tester, const RunSettings(model: 'opus', effort: 'high'), const RunSettings(model: 'haiku')), ['Opus', 'Haiku']);
    expect(await _shown(tester, const RunSettings(model: 'opus', effort: 'high'), const RunSettings(model: 'haiku', effort: 'low')), ['Opus High', 'Haiku Low']);
    expect(find.byType(Divider), findsNWidgets(2));
  });

  testWidgets('an effort or a mode is a small line of its own', (tester) async {
    expect(await _shown(tester, const RunSettings(effort: 'high'), const RunSettings(effort: 'low')), ['Effort High', 'Low']);
    expect(await _shown(tester, const RunSettings(mode: 'auto'), const RunSettings(mode: 'plan')), ['Auto', 'Plan']);
    expect(find.byType(Divider), findsNothing);
  });

  testWidgets('what it was reads like what it is now', (tester) async {
    for (final (from, to) in const [
      (RunSettings(agent: 'claude', model: 'opus'), RunSettings(agent: 'codex', model: 'gpt')),
      (RunSettings(model: 'opus'), RunSettings(model: 'haiku')),
      (RunSettings(mode: 'auto'), RunSettings(mode: 'plan')),
      (RunSettings(effort: 'high'), RunSettings(effort: 'low')),
    ]) {
      await _shown(tester, from, to);
      await tester.pumpAndSettle();
      final [before, after] = [for (final text in tester.widgetList<Text>(find.byType(Text))) text.style];
      expect(before, after);
    }
  });

  testWidgets('says only what it is now when nobody said what it was', (tester) async {
    expect(await _shown(tester, const RunSettings(), const RunSettings(model: 'haiku')), ['Switched to Haiku']);
    expect(await _shown(tester, const RunSettings(), const RunSettings(mode: 'plan')), ['Switched to Plan']);
  });
}
