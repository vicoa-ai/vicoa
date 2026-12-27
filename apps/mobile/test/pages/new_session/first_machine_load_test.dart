// Until the first machine list arrives it isn't known whether a computer is
// connected, so New Session shows neither the form nor the connect card.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/components/agent_type_icon/agent_type_icon_widget.dart';
import 'package:vicoa/components/connect_computer/connect_computer_widget.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/new_session/new_session_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

void main() {
  setUpAll(signInForTests);

  Future<void> open(WidgetTester tester, FakeVicoaApi api, Future<void> Function() body) async {
    tester.view
      ..physicalSize = const Size(900, 1400)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await api.run(() async {
      await tester.pumpWidget(ChangeNotifierProvider<FFAppState>.value(
        value: FFAppState(),
        child: MaterialApp.router(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          routerConfig: linkTestRouter(tabs: const NewSessionWidget()),
        ),
      ));
      await tester.pump(const Duration(milliseconds: 100));
      await body();
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 3));
    });
  }

  testWidgets('no agent shows while the first machine list loads', (tester) async {
    FFAppState().cachedMachines = [];
    final answer = Completer<Object>();
    final api = FakeVicoaApi()..responses['/api/v1/machines'] = answer.future;
    await open(tester, api, () async {
      expect(find.byType(AgentTypeIconWidget), findsNothing);
      expect(find.byType(ConnectComputerWidget), findsNothing);

      answer.complete({'machines': <Object>[]});
      for (var i = 0; i < 4; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(find.byType(ConnectComputerWidget), findsOneWidget);
      expect(find.byType(AgentTypeIconWidget), findsNothing);
    });
  });

  testWidgets('a cached machine keeps the form up while the list reloads', (tester) async {
    FFAppState().cachedMachines = [
      {'machine_id': 'mini', 'display_name': 'mini'},
    ];
    addTearDown(() => FFAppState().cachedMachines = []);
    final answer = Completer<Object>();
    final api = FakeVicoaApi()..responses['/api/v1/machines'] = answer.future;
    await open(tester, api, () async {
      expect(find.byType(AgentTypeIconWidget), findsOneWidget);
      answer.complete({'machines': FFAppState().cachedMachines});
      await tester.pump(const Duration(milliseconds: 100));
    });
  });
}
