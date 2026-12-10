// The new-session sheet on a machine's own model lists: "More models", each
// model's efforts, and lists that arrive while the sheet is open.
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/new_session/components/agent_config_sheet.dart';

const _codexLive = [
  CachedAgentEntry(id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', isDefault: true),
  CachedAgentEntry(id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', efforts: ['low', 'medium', 'high'], defaultEffort: 'high'),
  CachedAgentEntry(id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'ultra'], defaultEffort: 'medium', hidden: true, more: true),
];

AgentCatalog _codexMachine() => catalogWithCachedModels(agentCatalogFallback(), {'codex': _codexLive});

/// Opens the new-session sheet and returns a getter for what it popped.
Future<SessionConfig? Function()> _openSheet(WidgetTester tester, {required AgentCatalog catalog, required SessionConfig initial, ValueListenable<PickerLists?>? lists}) async {
  SessionConfig? picked;
  await tester.pumpWidget(
    MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Scaffold(
        body: Builder(
          builder: (context) => ElevatedButton(
            onPressed: () async {
              picked = await showAgentConfigSheet(context: context, catalog: catalog, initial: initial, lists: lists);
            },
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  return () => picked;
}

Future<void> _confirm(WidgetTester tester) async {
  await tester.tap(find.byIcon(Icons.check_rounded));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('older and hidden models sit under "More models", which opens in place', (tester) async {
    final result = await _openSheet(tester, catalog: _codexMachine(), initial: SessionConfig(agent: 'codex', model: 'gpt-6-luna'));

    await tester.tap(find.text('GPT-6-Luna').last);
    await tester.pumpAndSettle();
    expect(find.text('GPT-5.6-Luna'), findsOneWidget);
    expect(find.text('More models'), findsOneWidget);
    expect(find.text('GPT-5.6-Terra'), findsNothing);

    await tester.tap(find.text('More models'));
    await tester.pumpAndSettle();
    expect(find.text('GPT-5.6-Terra'), findsOneWidget);

    await tester.tap(find.text('GPT-5.6-Terra'));
    await tester.pumpAndSettle();
    expect(find.text('More models'), findsNothing);
    expect(find.text('GPT-5.6-Terra'), findsOneWidget);
    // The model's own default effort shows.
    expect(find.text('Medium'), findsOneWidget);

    await _confirm(tester);
    expect(result()!.model, 'gpt-5.6-terra');
  });

  testWidgets('the group starts open when the selected model is in it', (tester) async {
    await _openSheet(tester, catalog: _codexMachine(), initial: SessionConfig(agent: 'codex', model: 'gpt-5.6-terra'));

    await tester.tap(find.text('GPT-5.6-Terra').last);
    await tester.pumpAndSettle();
    // The trigger and the highlighted row in the open group.
    expect(find.text('GPT-5.6-Terra'), findsNWidgets(2));
    expect(find.text('More models'), findsOneWidget);
  });

  testWidgets("the effort list is the selected model's own, and a remembered effort survives a model that lacks it", (tester) async {
    final catalog = _codexMachine();
    final result = await _openSheet(tester, catalog: catalog, initial: SessionConfig(agent: 'codex', model: 'gpt-5.6-terra', reasoningEffort: 'ultra'));
    expect(find.text('Ultra'), findsOneWidget);

    await tester.tap(find.text('GPT-5.6-Terra').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('GPT-6-Luna'));
    await tester.pumpAndSettle();
    // GPT-6-Luna has no Ultra: its own default shows.
    expect(find.text('Ultra'), findsNothing);
    await tester.tap(find.text('Medium').last);
    await tester.pumpAndSettle();
    expect(find.text('Extra High'), findsOneWidget);
    expect(find.text('Ultra'), findsNothing);
    // Close the menu without picking.
    await tester.tapAt(const Offset(10, 10));
    await tester.pumpAndSettle();

    await _confirm(tester);
    // Stored as picked; what a spawn sends is the model's default.
    expect(result()!.reasoningEffort, 'ultra');
    expect(result()!.reconcileAgainst(catalog).reasoningEffort, 'medium');
  });

  testWidgets("the picker follows the machine's lists as they arrive", (tester) async {
    final lists = ValueNotifier<PickerLists?>(null);
    addTearDown(lists.dispose);
    await _openSheet(tester, catalog: agentCatalogFallback(), initial: SessionConfig(agent: 'codex', model: 'gpt-7-nova'), lists: lists);
    // Not in this build's catalog: the raw id, rather than a swap to a default.
    expect(find.text('gpt-7-nova'), findsOneWidget);

    lists.value = PickerLists(catalogWithCachedModels(agentCatalogFallback(), {
      'codex': [..._codexLive, const CachedAgentEntry(id: 'gpt-7-nova', label: 'GPT-7 Nova', efforts: ['low', 'high'], defaultEffort: 'high')],
    }));
    await tester.pumpAndSettle();
    expect(find.text('gpt-7-nova'), findsNothing);
    expect(find.text('GPT-7 Nova'), findsOneWidget);
    expect(find.text('High'), findsOneWidget);
  });

  testWidgets("a remembered model stays until the machine's lists settle without it", (tester) async {
    final lists = ValueNotifier<PickerLists?>(PickerLists(_codexMachine(), settled: false));
    addTearDown(lists.dispose);
    final result = await _openSheet(tester, catalog: agentCatalogFallback(), initial: SessionConfig(agent: 'codex', model: 'gpt-7-nova'), lists: lists);
    // Still re-reading the machine's CLIs: kept.
    expect(find.text('gpt-7-nova'), findsOneWidget);

    lists.value = PickerLists(_codexMachine());
    await tester.pumpAndSettle();
    // Settled without it: the machine's default shows.
    expect(find.text('gpt-7-nova'), findsNothing);
    expect(find.text('GPT-6-Luna'), findsOneWidget);

    await _confirm(tester);
    // What the user picked is still what is stored.
    expect(result()!.model, 'gpt-7-nova');
  });
}
