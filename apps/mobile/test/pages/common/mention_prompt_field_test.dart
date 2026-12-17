import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/constants/slash_commands.dart';
import 'package:vicoa/custom_code/actions/index.dart' as actions;
import 'package:vicoa/custom_code/utils/slash_command_utils.dart';
import 'package:vicoa/pages/agent_chat/components/slash_commands.dart';
import 'package:vicoa/pages/common/mention_prompt_field.dart';

import '../../support/fake_vicoa_api.dart';

Future<void> _type(WidgetTester tester, String agentId, String text) async {
  final controller = TextEditingController();
  addTearDown(controller.dispose);
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(body: Center(child: MentionPromptField(controller: controller, machineId: 'mac', projectPath: '/code/app', agentType: agentId))),
  ));
  await tester.tap(find.byType(TextField));
  await tester.enterText(find.byType(TextField), text);
  await tester.pumpAndSettle();
}

void main() {
  setUpAll(() async {
    GoogleFonts.config.allowRuntimeFetching = false;
    await signInForTests();
  });

  testWidgets('a Claude prompt shows the built-in commands that match', (tester) async {
    await _type(tester, 'claude', '/comp');
    expect(find.text('/compact'), findsOneWidget);
  });

  testWidgets("a Copilot prompt shows Copilot's commands only", (tester) async {
    const scope = SlashCommandScope(agentId: 'copilot', machineId: 'mac', projectPath: '/code/app');
    unawaited(actions.SlashCommandsCache.instance.write(scope.key, const [SlashCommand(command: '/compare', description: 'Compare two branches')], hash: 'h'));
    await _type(tester, 'copilot', '/comp');
    expect(find.text('/compare'), findsOneWidget);
    expect(find.text('/compact'), findsNothing);
  });

  testWidgets('an agent that announced nothing has no panel', (tester) async {
    await _type(tester, 'cursor', '/');
    expect(find.byType(SlashCommandSuggestions), findsNothing);
  });
}
