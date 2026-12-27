import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/components/agent_type_icon/agent_type_icon_widget.dart';
import 'package:vicoa/custom_code/utils/session_messages.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/l10n/app_localizations_en.dart';
import 'package:vicoa/pages/agent_chat/components/session_message_row.dart';

SessionMessage _message({SessionEvent? event, bool isInstruction = false, String? title = 'Fix login', String? agentType, String body = 'All tests pass.\n\nMerged.'}) =>
    SessionMessage(fromSessionId: 's1', title: title, agentType: agentType, event: event, isAnswer: false, isInstruction: isInstruction, body: body);

class _Host extends StatefulWidget {
  const _Host({super.key, required this.message, required this.onOpenSender});

  final SessionMessage message;
  final VoidCallback onOpenSender;

  @override
  State<_Host> createState() => _HostState();
}

class _HostState extends State<_Host> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) => SessionMessageRow(
        message: widget.message,
        expanded: _expanded,
        onToggle: () => setState(() => _expanded = !_expanded),
        body: (_) => Text(widget.message.body),
        onOpenSender: widget.onOpenSender,
      );
}

Future<void> _pump(WidgetTester tester, SessionMessage message, {VoidCallback? onOpenSender}) => tester.pumpWidget(MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Scaffold(
        body: SizedBox(width: 360, child: _Host(key: UniqueKey(), message: message, onOpenSender: onOpenSender ?? () {})),
      ),
    ));

void main() {
  testWidgets('an instruction is shown whole, under its sender, which opens it', (tester) async {
    var opened = 0;
    await _pump(tester, _message(isInstruction: true), onOpenSender: () => opened++);
    expect(find.text('All tests pass.\n\nMerged.'), findsOneWidget);
    expect(find.byIcon(Icons.keyboard_arrow_right_rounded), findsNothing);
    await tester.tap(find.text('Fix login'));
    expect(opened, 1);
  });

  testWidgets('is signed with the logo of the agent that sent it', (tester) async {
    await _pump(tester, _message(agentType: 'codex'));
    expect(find.byType(AgentTypeIconWidget), findsOneWidget);
    await _pump(tester, _message());
    expect(find.byType(AgentTypeIconWidget), findsNothing);
  });

  testWidgets('a report is one line that opens to the rest and folds again', (tester) async {
    await _pump(tester, _message());
    expect(find.text('All tests pass.'), findsOneWidget);
    await tester.tap(find.text('All tests pass.'));
    await tester.pumpAndSettle();
    expect(find.text('All tests pass.\n\nMerged.'), findsOneWidget);
    expect(find.text('All tests pass.'), findsNothing);
    await tester.tap(find.byIcon(Icons.keyboard_arrow_right_rounded));
    await tester.pumpAndSettle();
    expect(find.text('All tests pass.\n\nMerged.'), findsNothing);
  });

  testWidgets('an event says what happened first', (tester) async {
    await _pump(tester, _message(event: SessionEvent.turnEnded, title: null));
    expect(find.text('another session'), findsOneWidget);
    expect(find.text('finished its turn: All tests pass.'), findsOneWidget);
  });

  testWidgets('an event that carries nothing has nothing to open', (tester) async {
    await _pump(tester, _message(event: SessionEvent.offline, body: ''));
    expect(find.text('went offline'), findsOneWidget);
    expect(find.byIcon(Icons.keyboard_arrow_right_rounded), findsNothing);
  });

  testWidgets('every kind fits a narrow phone with a long title', (tester) async {
    final title = 'Move the session list onto the new paging route ' * 2;
    for (final event in [null, ...SessionEvent.values]) {
      await _pump(tester, _message(event: event, title: title));
      expect(tester.takeException(), isNull, reason: event?.wire);
    }
    await _pump(tester, _message(isInstruction: true, title: title));
    expect(tester.takeException(), isNull);
  });

  test('sessionMessageLine names an event that carries nothing', () {
    final l10n = AppLocalizationsEn();
    expect(sessionMessageLine(l10n, _message(event: SessionEvent.offline, body: '')), 'went offline');
    expect(sessionMessageLine(l10n, _message(event: SessionEvent.failed)), 'failed: All tests pass.');
    expect(sessionMessageLine(l10n, _message()), 'All tests pass.');
  });
}
