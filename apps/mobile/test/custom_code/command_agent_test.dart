import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/constants/slash_commands.dart';
import 'package:vicoa/custom_code/utils/command_agent.dart';

void main() {
  test("uses the session's configured agent, whatever its display name says", () {
    expect(commandAgentId(configuredAgent: 'copilot', agentTypeName: 'Copilot CLI'), 'copilot');
    expect(commandAgentId(configuredAgent: ' OMP ', agentTypeName: 'My coding agent'), 'omp');
    expect(commandAgentId(configuredAgent: 'claude', agentTypeName: 'Claude Code'), 'claude');
  });

  test('keeps a user-defined provider apart from the agent it is named after', () {
    expect(commandAgentId(configuredAgent: 'my-claude', agentTypeName: 'Claude (work)'), 'my-claude');
    expect(getDefaultCommands('my-claude'), isEmpty);
  });

  const byName = {
    'Claude Code': 'claude',
    'Codex': 'codex',
    'OpenCode': 'opencode',
    'Copilot CLI': 'copilot',
    'Gemini CLI': 'gemini',
    'Kimi CLI': 'kimi',
    'Cursor': 'cursor',
    'Hermes': 'hermes',
    'Pi': 'pi',
    'Oh My Pi': 'omp',
    'claude code (laptop)': 'claude',
  };
  byName.forEach((name, id) {
    test('resolves $name without a config to $id', () {
      expect(commandAgentId(agentTypeName: name), id);
      expect(commandAgentId(configuredAgent: '', agentTypeName: name), id);
    });
  });

  test('never turns an unknown agent into Claude', () {
    expect(commandAgentId(agentTypeName: 'Spicy Agent'), 'spicyagent');
    expect(commandAgentId(), isNull);
    expect(getDefaultCommands('spicyagent'), isEmpty);
  });

  test('only Claude, Codex and OpenCode have a built-in list', () {
    final withList = [
      for (final agent in agentCatalogFallback().agents)
        if (getDefaultCommands(agent.id).isNotEmpty) agent.id,
    ];
    expect(withList, unorderedEquals(['claude', 'codex', 'opencode']));
    expect(getDefaultCommands('claude').map((c) => c.command), contains('/compact'));
  });
}
