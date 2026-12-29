import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/backend/chat_run.dart';
import 'package:vicoa/custom_code/utils/machine_agents.dart';
import 'package:vicoa/custom_code/utils/run_with.dart';

final _catalog = AgentCatalog.fromJson({
  'version': 'test',
  'agents': [
    {
      'id': 'claude',
      'label': 'Claude Code',
      'thinking_efforts': [
        {'id': 'high', 'label': 'High', 'is_default': true},
        {'id': 'medium', 'label': 'Medium'},
        {'id': 'low', 'label': 'Low'},
      ],
      'permission_modes': [
        {'id': 'default', 'label': 'Default', 'is_default': true},
        {'id': 'plan', 'label': 'Plan'},
        {'id': 'bypassPermissions', 'label': 'YOLO'},
      ],
      'models': [
        {'id': 'opus', 'label': 'Opus', 'is_default': true},
        {'id': 'fable', 'label': 'Fable'},
      ],
    },
    {
      'id': 'codex',
      'label': 'Codex',
      'live_permission_modes': true,
      'reasoning_efforts': [
        {'id': 'high', 'label': 'High'},
        {'id': 'medium', 'label': 'Medium', 'is_default': true},
      ],
      'permission_modes': [
        {'id': 'ask', 'label': 'Ask'},
        {'id': 'readOnly', 'label': 'Read only'},
        {'id': 'bypassPermissions', 'label': 'Full access'},
      ],
      'models': [
        {'id': 'gpt', 'label': 'GPT', 'is_default': true},
        {'id': 'gpt-mini', 'label': 'GPT Mini'},
      ],
    },
    {'id': 'cursor', 'label': 'Cursor'},
  ],
});

const _nothing = RunSettings();
const _claude = RunSettings(agent: 'claude', model: 'opus', effort: 'high', mode: 'default');
const _codex = RunSettings(agent: 'codex', model: 'gpt', effort: 'medium', mode: 'ask');
const _all = MachineAgents(installed: [(id: 'claude', label: 'Claude Code'), (id: 'codex', label: 'Codex')], missing: [(id: 'cursor', label: 'Cursor')]);

ChatRun _run({RunSettings sent = _nothing, RunSettings picked = _nothing, bool takesRunWith = true, MachineAgents? offered = _all, Map<String, LeftAgent> left = const {}}) => ChatRun(
      reported: _claude,
      sent: sent,
      picked: picked,
      takesRunWith: takesRunWith,
      runningAgent: _catalog.agentById('claude'),
      runningLabel: 'Claude Code',
      catalog: _catalog,
      offered: offered,
      left: left,
    );

void main() {
  test('asks for nothing while nothing is picked', () {
    final run = _run();
    expect(run.runWith, isNull);
    expect(run.current?.modelLabel, 'Opus');
    expect(run.current?.effortText, 'High');
    expect([for (final agent in run.agents) agent.id], ['claude', 'codex']);
    expect(run.modeTarget, ModeTarget.runningAgent);
  });

  test('a picked model waits for the next message', () {
    final picked = _run().pickedAfter((agentId: 'claude', model: 'fable', effort: null));
    expect(picked, const RunSettings(model: 'fable'));
    final run = _run(picked: picked);
    expect(run.current?.modelLabel, 'Fable');
    expect(run.runWith, const RunWith(asks: RunSettings(model: 'fable'), replaces: RunSettings(model: 'opus')));
  });

  test('picking what runs already takes the pick back', () {
    final run = _run(picked: const RunSettings(model: 'fable', effort: 'low'));
    expect(run.pickedAfter((agentId: 'claude', model: 'opus', effort: null)), const RunSettings(effort: 'low'));
  });

  test('a picked agent brings its own settings and mode', () {
    final picked = _run().pickedAfter((agentId: 'codex', model: null, effort: null));
    expect(picked, _codex);
    final run = _run(picked: picked);
    expect(run.switchesAgent, isTrue);
    expect(run.current?.label, 'Codex');
    expect(run.modeTarget, ModeTarget.nextAgent);
    expect([for (final mode in run.modes) mode.id], ['ask', 'readOnly', 'bypassPermissions']);
    expect(run.pickedAfterMode('readOnly').mode, 'readOnly');
    expect(run.runWith?.replaces, _claude);
  });

  test('a model of another agent picks both', () {
    expect(_run().pickedAfter((agentId: 'codex', model: 'gpt-mini', effort: null)).model, 'gpt-mini');
  });

  test('going back to the running agent asks for nothing', () {
    final run = _run(picked: _codex);
    expect(run.pickedAfter((agentId: 'claude', model: null, effort: null)), _nothing);
  });

  test('a sent model shows as running before the agent confirms it', () {
    final run = _run(sent: const RunSettings(model: 'fable'));
    expect(run.current?.modelLabel, 'Fable');
    expect(run.arrivingAgent, isNull);
    expect(run.runWith, isNull);
  });

  test('once its message is sent, only the arriving agent can change its mode', () {
    final run = _run(sent: _codex);
    expect(run.arrivingAgent, 'codex');
    expect(run.current?.label, 'Codex');
    expect(run.modeTarget, ModeTarget.none);
  });

  test('an agent that ran here before comes back as it was', () {
    const ran = RunSettings(agent: 'codex', model: 'gpt-mini', effort: 'high', mode: 'readOnly');
    final run = _run(left: {'codex': const LeftAgent(settings: ran, modeAfter: 'default')});
    expect(run.pickedAfter((agentId: 'codex', model: null, effort: null)), ran);
  });

  test('offers the running agent alone where it cannot be changed', () {
    expect([for (final agent in _run(offered: null).agents) agent.id], ['claude']);
  });

  test('keeps offering the running agent after the machine dropped it', () {
    const dropped = MachineAgents(installed: [(id: 'codex', label: 'Codex')], missing: [(id: 'claude', label: 'Claude Code')]);
    expect([for (final agent in _run(offered: dropped).agents) agent.id], ['claude', 'codex']);
  });

  test('a session that takes no run_with ignores picks', () {
    final run = _run(takesRunWith: false, picked: const RunSettings(model: 'fable'));
    expect(run.runWith, isNull);
    expect(run.current?.modelLabel, 'Opus');
  });
}
