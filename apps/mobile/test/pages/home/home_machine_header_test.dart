// The Machines view's line above a machine's sessions: the machine's name, and
// an "offline" tag only when it is offline.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/home/home_machine_header.dart';

Future<void> _pump(WidgetTester tester, {required bool offline}) async {
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(
      body: SizedBox(
        width: 240.0,
        child: HomeMachineHeader(label: 'A machine with a rather long display name', offline: offline),
      ),
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('an online machine shows its name alone', (tester) async {
    await _pump(tester, offline: false);
    expect(find.text('A machine with a rather long display name'), findsOneWidget);
    expect(find.text('offline'), findsNothing);
  });

  testWidgets('an offline machine is tagged, and a long name still fits', (tester) async {
    await _pump(tester, offline: true);
    expect(find.text('offline'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
