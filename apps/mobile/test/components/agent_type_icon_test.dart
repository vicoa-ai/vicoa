// The agent marks are drawn in Flutter: Vicoa's logo for Vicoa, letters for
// every other agent.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/components/agent_type_icon/agent_type_icon_widget.dart';

Future<void> _pump(WidgetTester tester, String? name) => tester.pumpWidget(
      MaterialApp(home: Center(child: AgentTypeIconWidget(agentTypeName: name, size: 20.0))),
    );

void main() {
  testWidgets('known agents get their own letters, whatever name they come under', (tester) async {
    const letters = {
      'claude': 'CC',
      'Claude Code': 'CC',
      'codex': 'CX',
      'opencode': 'OC',
      'Copilot': 'CP',
      'cursor': 'CU',
      'Oh My Pi': 'OP',
      'pi': 'PI',
    };
    for (final entry in letters.entries) {
      await _pump(tester, entry.key);
      expect(find.text(entry.value), findsOneWidget, reason: entry.key);
      expect(find.byType(Image), findsNothing, reason: entry.key);
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('any other agent gets its initial', (tester) async {
    await _pump(tester, 'my-bot');
    expect(find.text('M'), findsOneWidget);
  });

  testWidgets('Vicoa gets its logo, and an agent with no name nothing', (tester) async {
    await _pump(tester, 'Vicoa');
    expect(find.byType(Image), findsOneWidget);

    await _pump(tester, null);
    expect(find.byType(Image), findsNothing);
    expect(find.byType(Text), findsNothing);
  });

  testWidgets('the letters keep their size when the system font grows', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: MediaQuery(
        data: MediaQueryData(textScaler: TextScaler.linear(3)),
        child: Center(child: AgentTypeIconWidget(agentTypeName: 'codex', size: 20.0)),
      ),
    ));
    expect(tester.getSize(find.text('CX')).width, lessThanOrEqualTo(20.0));
  });
}
