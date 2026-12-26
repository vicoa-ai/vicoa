import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/session_messages.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/agent_chat/components/session_message_row.dart';

SessionMessage _message({SessionEvent? event, bool isAnswer = false, String? title = 'Fix login'}) =>
    SessionMessage(fromSessionId: 's1', title: title, event: event, isAnswer: isAnswer, body: 'All tests pass.');

Future<void> _pump(WidgetTester tester, SessionMessage message, {VoidCallback? onOpenSender}) => tester.pumpWidget(MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Scaffold(
        body: SizedBox(
          width: 360,
          child: SessionMessageRow(message: message, time: '9:41 AM', body: (_) => Text(message.body), onOpenSender: onOpenSender ?? () {}),
        ),
      ),
    ));

void main() {
  testWidgets('a message names its sender, which opens it', (tester) async {
    var opened = 0;
    await _pump(tester, _message(), onOpenSender: () => opened++);
    expect(find.text('From session Fix login'), findsOneWidget);
    expect(find.text('All tests pass.'), findsOneWidget);
    expect(find.text('9:41 AM'), findsOneWidget);
    await tester.tap(find.text('From session Fix login'));
    expect(opened, 1);
  });

  testWidgets('an answer says so, and an untitled sender still has a name', (tester) async {
    await _pump(tester, _message(isAnswer: true, title: null));
    expect(find.text('Answer from session another session'), findsOneWidget);
  });

  testWidgets('an event is one line whose text opens on tap', (tester) async {
    await _pump(tester, _message(event: SessionEvent.turnEnded));
    expect(find.text('finished its turn'), findsOneWidget);
    expect(find.text('All tests pass.'), findsNothing);
    await tester.tap(find.text('Show reply'));
    await tester.pump();
    expect(find.text('All tests pass.'), findsOneWidget);
  });

  testWidgets('an event whose words say it all has nothing to open', (tester) async {
    await _pump(tester, _message(event: SessionEvent.offline));
    expect(find.text('went offline'), findsOneWidget);
    expect(find.byIcon(Icons.keyboard_arrow_right_rounded), findsNothing);
  });

  testWidgets('every event fits a narrow phone with a long title', (tester) async {
    for (final event in SessionEvent.values) {
      await _pump(tester, _message(event: event, title: 'Move the session list onto the new paging route ' * 2));
      expect(tester.takeException(), isNull, reason: event.wire);
    }
  });
}
