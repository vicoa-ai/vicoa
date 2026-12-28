// A new automation offers an agent once a computer is connected.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/automations/automation_edit_sheet.dart';

import '../../support/fake_vicoa_api.dart';

final _catalog = AgentCatalog.fromJson({
  'agents': [
    {
      'id': 'claude',
      'label': 'Claude Code',
      'default_model': 'default',
      'models': [
        {'id': 'default', 'label': 'Default'},
      ],
    },
  ],
});

void main() {
  setUpAll(signInForTests);

  Future<void> open(WidgetTester tester, List<dynamic> machines, void Function(AppLocalizations l10n) check) async {
    tester.view
      ..physicalSize = const Size(900, 1400)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('flutter_timezone'), (_) async => {'identifier': 'UTC'});
    final api = FakeVicoaApi()..responses['/api/v1/machines'] = {'machines': machines};
    late BuildContext context;
    await api.run(() async {
      await tester.pumpWidget(MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Builder(builder: (c) {
          context = c;
          return const Scaffold();
        }),
      ));
      showAutomationEditSheet(context: context, machines: machines, catalog: _catalog);
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      check(AppLocalizations.of(context));
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 3));
    });
  }

  testWidgets('no agent row without a computer', (tester) async {
    await open(tester, [], (l10n) {
      expect(find.text(l10n.automationsProject), findsOneWidget);
      expect(find.text(l10n.automationsAgent), findsNothing);
      expect(find.textContaining('Claude'), findsNothing);
    });
  });

  testWidgets('the agent row is there with one', (tester) async {
    await open(tester, [
      {'machine_id': 'mini', 'display_name': 'mini', 'last_heartbeat_at': DateTime.now().toUtc().toIso8601String()},
    ], (l10n) {
      expect(find.text(l10n.automationsAgent), findsOneWidget);
    });
  });
}
