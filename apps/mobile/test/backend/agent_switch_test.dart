import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/backend/agent_modes.dart';
import 'package:vicoa/backend/agent_switch.dart';
import 'package:vicoa/custom_code/utils/run_with.dart';

final _codex = CatalogAgent.fromJson({
  'id': 'codex',
  'label': 'Codex',
  'live_permission_modes': true,
  'reasoning_efforts': [
    {'id': 'low', 'label': 'Low'},
    {'id': 'medium', 'label': 'Medium', 'is_default': true},
    {'id': 'high', 'label': 'High'},
  ],
  'permission_modes': [
    {'id': 'default', 'label': 'Default', 'is_default': true},
    {'id': 'ask', 'label': 'Ask'},
    {'id': 'bypassPermissions', 'label': 'Full Access'},
  ],
  'models': [
    {'id': 'gpt', 'label': 'GPT', 'is_default': true},
    {
      'id': 'gpt-mini',
      'label': 'GPT Mini',
      'efforts': ['low', 'medium']
    },
  ],
});
final _catalog = AgentCatalog(version: '', minCliVersion: '', minClientVersion: '', agents: [_codex]);
final _builtIn = agentCatalogFallback();

RunSettings _settings({LeftAgent? left, SessionConfig? lastUsed}) => settingsForAgent('codex',
    catalog: _catalog, listsSettled: true, left: left, lastUsed: lastUsed, switchingFrom: const RunSettings(agent: 'claude', model: 'opus', effort: 'high', mode: 'default'));

void main() {
  group('settingsForAgent', () {
    test('starts on what a new session would', () {
      expect(_settings(), const RunSettings(agent: 'codex', model: 'gpt', effort: 'medium', mode: 'ask'));
      final lastUsed = SessionConfig(agent: 'codex', model: 'gpt-mini', reasoningEffort: 'low', permissionMode: 'bypassPermissions');
      expect(_settings(lastUsed: lastUsed), const RunSettings(agent: 'codex', model: 'gpt-mini', effort: 'low', mode: 'ask'));
    });

    test('goes back to what it ran with in this chat', () {
      const ran = RunSettings(agent: 'codex', model: 'gpt-mini', effort: 'low', mode: 'default');
      expect(_settings(left: const LeftAgent(settings: ran, modeAfter: 'default')), ran);
    });

    test('does not bring back a mode the user has moved away from since', () {
      const ran = RunSettings(agent: 'codex', model: 'gpt', effort: 'low', mode: 'bypassPermissions');
      expect(_settings(left: const LeftAgent(settings: ran, modeAfter: 'bypassPermissions')).mode, 'ask');
    });
  });

  group('pickForOtherAgent', () {
    const picked = RunSettings(agent: 'codex', model: 'gpt', effort: 'high', mode: 'ask');

    test('moves the effort to one the new model takes', () {
      expect(pickForOtherAgent(picked, const RunSettings(model: 'gpt-mini'), _codex), picked.withChanges(const RunSettings(model: 'gpt-mini', effort: 'medium')));
    });

    test('gives a model without an effort its default one', () {
      const bare = RunSettings(agent: 'codex', model: 'gpt', mode: 'ask');
      expect(pickForOtherAgent(bare, const RunSettings(), _codex), picked.withChanges(const RunSettings(effort: 'medium')));
    });
  });

  test('pickForRunningAgent changes nothing until something is picked', () {
    const runs = RunSettings(agent: 'codex', model: 'gpt-mini', effort: 'high');
    expect(pickForRunningAgent(runs, const RunSettings(), _codex), runs);
    expect(pickForRunningAgent(runs, const RunSettings(model: 'gpt-mini'), _codex).effort, 'medium');
  });

  group('modeAfterSwitch', () {
    const cases = [
      ('claude', 'default', 'codex', 'ask'),
      ('claude', 'plan', 'codex', 'readOnly'),
      ('claude', 'acceptEdits', 'codex', 'ask'),
      ('claude', 'auto', 'codex', 'auto'),
      ('claude', 'bypassPermissions', 'codex', 'bypassPermissions'),
      ('codex', 'readOnly', 'claude', 'plan'),
      ('codex', 'default', 'claude', 'default'),
      ('codex', 'ask', 'claude', 'default'),
      ('claude', 'plan', 'opencode', 'plan'),
      ('claude', 'bypassPermissions', 'opencode', 'build'),
      ('claude', 'plan', 'cursor', 'plan'),
      ('cursor', 'ask', 'claude', 'plan'),
      ('gemini', 'autoEdit', 'claude', 'acceptEdits'),
      ('codex', 'profile:mine', 'claude', 'default'),
      ('claude', null, 'codex', 'ask'),
    ];
    for (final (from, mode, to, expected) in cases) {
      test('$from on $mode to $to gives $expected', () {
        expect(modeAfterSwitch(RunSettings(agent: from, mode: mode), _builtIn.agentById(to)!, null), expected);
      });
    }

    test('goes stricter when the model does not take the mode', () {
      final picky = CatalogAgent.fromJson({
        'id': 'picky',
        'label': 'Picky',
        'models': [
          {
            'id': 'big',
            'label': 'Big',
            'permission_modes': ['auto']
          },
          {'id': 'small', 'label': 'Small'},
        ],
        'permission_modes': [
          {'id': 'default', 'label': 'Ask'},
          {'id': 'acceptEdits', 'label': 'Accept edits'},
          {'id': 'auto', 'label': 'Auto', 'opt_in': true},
        ],
      });
      const auto = RunSettings(agent: 'claude', mode: 'auto');
      expect(modeAfterSwitch(auto, picky, 'small'), 'acceptEdits');
      expect(modeAfterSwitch(auto, picky, 'big'), 'auto');
    });

    test('leaves an agent with modes of its own on its default', () {
      const plan = RunSettings(agent: 'claude', mode: 'plan');
      CatalogAgent custom(List<Map<String, Object>> modes) => CatalogAgent.fromJson({'id': 'custom', 'label': 'Custom', 'permission_modes': modes});
      final modes = [
        {'id': 'x', 'label': 'X'},
        {'id': 'y', 'label': 'Y', 'is_default': true},
      ];
      expect(modeAfterSwitch(plan, custom(modes), null), 'y');
      expect(modeAfterSwitch(plan, custom(const []), null), isNull);
    });
  });

  test('only a chat taken over offers the modes older machines do not know', () {
    Iterable<String> ids(List<CatalogEnumEntry> modes) => modes.map((mode) => mode.id);
    expect(ids(takeoverModes(_builtIn.agentById('codex'), null)), contains('ask'));
    expect(ids(startModes(_builtIn.agentById('codex'), null)), isNot(contains('ask')));
    expect(ids(startModes(_builtIn.agentById('opencode'), null)), ['build', 'plan']);
  });
}
