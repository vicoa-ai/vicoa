import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/custom_code/widgets/reference_details.dart';
import 'package:vicoa/l10n/app_localizations.dart';

void main() {
  setUpAll(() => GoogleFonts.config.allowRuntimeFetching = false);

  testWidgets('shut until tapped, then shows what the agent was told', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Scaffold(body: ReferenceDetails(details: 'Task VIC-42: Fix it\nstatus: todo')),
    ));
    expect(find.text('Reference details'), findsOneWidget);
    expect(find.textContaining('status: todo'), findsNothing);

    await tester.tap(find.text('Reference details'));
    await tester.pumpAndSettle();
    expect(find.textContaining('status: todo'), findsOneWidget);

    await tester.tap(find.text('Reference details'));
    await tester.pumpAndSettle();
    expect(find.textContaining('status: todo'), findsNothing);
  });
}
