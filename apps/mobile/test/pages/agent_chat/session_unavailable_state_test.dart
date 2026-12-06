import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/agent_chat/components/session_unavailable_state.dart';

Future<void> _pump(WidgetTester tester, Locale locale) {
  return tester.pumpWidget(MaterialApp(
    locale: locale,
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: const Scaffold(body: SessionUnavailableState()),
  ));
}

void main() {
  testWidgets('explains the session is gone, with no Retry', (tester) async {
    await _pump(tester, const Locale('en'));
    expect(find.text('Session unavailable'), findsOneWidget);
    expect(find.text('This session was deleted, or it is no longer shared with you.'), findsOneWidget);
    expect(find.text('Retry'), findsNothing);
  });

  testWidgets('is translated', (tester) async {
    await _pump(tester, const Locale('zh'));
    expect(find.text('会话不可用'), findsOneWidget);
  });
}
