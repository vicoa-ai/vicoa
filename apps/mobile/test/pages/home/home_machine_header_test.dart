// The Machines view's section header: the machine's name, an "offline" tag
// only when it is offline, and a tap that folds the section.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/home/home_machine_header.dart';

Future<List<int>> _pump(WidgetTester tester, {required bool offline}) async {
  final taps = <int>[];
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(
      body: SizedBox(
        width: 240.0,
        child: HomeMachineHeader(
          label: 'A machine with a rather long display name',
          offline: offline,
          collapsed: false,
          onTap: () => taps.add(1),
        ),
      ),
    ),
  ));
  await tester.pumpAndSettle();
  return taps;
}

void main() {
  testWidgets('an online machine shows its name alone', (tester) async {
    final taps = await _pump(tester, offline: false);
    expect(find.text('A machine with a rather long display name'), findsOneWidget);
    expect(find.text('offline'), findsNothing);
    await tester.tap(find.byType(HomeMachineHeader));
    expect(taps, hasLength(1));
  });

  testWidgets('an offline machine is tagged, and a long name still fits', (tester) async {
    await _pump(tester, offline: true);
    expect(find.text('offline'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
