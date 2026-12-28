import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/components/agent_model_picker/agent_picker_data.dart';
import 'package:vicoa/l10n/app_localizations_en.dart';
import 'package:vicoa/pages/automations/automation_agent.dart';

import '../../support/fake_vicoa_api.dart';

final _catalog = AgentCatalog.fromJson({
  'version': 'test',
  'agents': [
    {
      'id': 'claude',
      'label': 'Claude Code',
      'models': [
        {'id': 'm1', 'label': 'Model One', 'is_default': true},
        {'id': 'm2', 'label': 'Model Two'},
      ],
      'thinking_efforts': [
        {'id': 'low', 'label': 'Low', 'is_default': true},
        {'id': 'high', 'label': 'High'},
        {'id': 'max', 'label': 'Max'},
      ],
      'permission_modes': [
        {'id': 'auto', 'label': 'Auto', 'is_default': true},
        {'id': 'plan', 'label': 'Plan'},
      ],
    },
    {
      'id': 'codex',
      'label': 'Codex',
      'models': [
        {'id': 'c1', 'label': 'Codex One', 'is_default': true},
        {'id': 'c2', 'label': 'Codex Two'},
      ],
    },
    {'id': 'cursor', 'label': 'Cursor'},
  ],
});

const _reviewer = {
  'id': 'p-reviewer',
  'name': 'Reviewer',
  'agent': 'claude',
  'config': {'agent': 'claude', 'model': 'm2'},
  'system_prompt': 'Review carefully.',
  'team_id': null,
};
const _onCursor = {'id': 'p-cursor', 'name': 'Cursor fan', 'agent': 'cursor', 'config': {}, 'system_prompt': null, 'team_id': null};

Map<String, dynamic> _machine({bool takesInstructions = true}) => {
      'machine_id': 'mini',
      'metadata': {
        'available_agents': {'claude': true, 'codex': true, 'cursor': false},
        'capabilities': [if (takesInstructions) 'system-prompt'],
      },
    };

final _l10n = AppLocalizationsEn();

RunPick _pick(String agentId, {String? model, String? effort}) => (agentId: agentId, model: model, effort: effort);

/// On a machine whose lists have loaded, with the saved agents known.
Future<AutomationAgent> _agent({SessionConfig? config, String? profileId, bool takesInstructions = true, Object? lists = const {'agent_models': {}, 'agent_modes': {}}}) async {
  final agent = AutomationAgent(base: _catalog, config: config ?? SessionConfig.defaultsFor(_catalog, 'claude'), profileId: profileId);
  final api = FakeVicoaApi()
    ..responses['/api/v1/machines/mini/agent-models'] = lists
    ..responses['/api/v1/agents'] = const [_reviewer, _onCursor];
  await api.run(() async {
    agent.setMachine('mini', _machine(takesInstructions: takesInstructions));
    await agent.loadSavedAgents();
    await Future.doWhile(() async {
      await Future<void>.delayed(Duration.zero);
      return !agent.listsLoaded;
    }).timeout(const Duration(seconds: 5));
  });
  addTearDown(agent.dispose);
  return agent;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(signInForTests);

  test('a model picked for the same agent keeps the rest of its settings', () async {
    final agent = await _agent(config: SessionConfig(agent: 'claude', model: 'm1', thinkingEffort: 'high', permissionMode: 'plan'));
    agent.pick(_pick('claude', model: 'm2'));
    expect(agent.config.toJson(), {'agent': 'claude', 'model': 'm2', 'thinking_effort': 'high', 'permission_mode': 'plan'});
  });

  test('an agent picked again comes back with what it was left with', () async {
    final agent = await _agent();
    agent.pick(_pick('claude', model: 'm2', effort: 'high'));
    agent.pick(_pick('codex'));
    expect(agent.config.model, 'c1');
    agent.pick(_pick('claude'));
    expect((agent.config.model, agent.config.thinkingEffort), ('m2', 'high'));
  });

  test('stores a config nobody touched as it was, listed or not', () async {
    final agent = await _agent(config: SessionConfig(agent: 'claude', model: 'gone'));
    expect(agent.config.toJson(), {'agent': 'claude', 'model': 'gone'});
    expect(agent.run.model, 'm1');
    agent.pick(_pick('claude'));
    expect(agent.config.model, 'gone');
  });

  test('keeps a model the catalog does not name until the lists of the machine are here', () async {
    final agent = AutomationAgent(base: _catalog, config: SessionConfig(agent: 'claude', model: 'gone'));
    addTearDown(agent.dispose);
    expect(agent.run.model, 'gone');
  });

  test('picks from the lists of the machine', () async {
    final agent = await _agent(lists: {
      'agent_models': {
        'codex': [
          {'id': 'live', 'label': 'Live', 'is_default': true},
        ],
      },
      'agent_modes': {},
    });
    agent.pick(_pick('codex'));
    expect(agent.config.model, 'live');
  });

  group('a saved agent', () {
    test('is taken whole, with no mode to set', () async {
      final agent = await _agent();
      agent.pickSaved(_reviewer);
      expect((agent.profileId, agent.profileChanged, agent.config.model), ('p-reviewer', true, 'm2'));
      final data = agent.pickerData(_l10n);
      expect((data.mode, data.current.model, data.saved?.selected?['id']), (null, 'm2', 'p-reviewer'));
    });

    test('left with None gives back what it was picked over', () async {
      final agent = await _agent();
      agent.pick(_pick('codex', model: 'c2'));
      agent.pickSaved(_reviewer);
      agent.pickSaved(null);
      expect((agent.profileId, agent.config.agent, agent.config.model), (null, 'codex', 'c2'));
    });

    test('left for its own agent starts from what it was saved with', () async {
      final agent = await _agent(profileId: 'p-reviewer');
      agent.pick(_pick('claude'));
      expect((agent.profileId, agent.profileChanged, agent.config.model), (null, true, 'm2'));
    });

    test('left for another agent starts from its defaults', () async {
      final agent = await _agent(profileId: 'p-reviewer');
      agent.pick(_pick('codex'));
      expect((agent.profileId, agent.config.agent, agent.config.model), (null, 'codex', 'c1'));
    });

    test('this app could not list stays linked until something else is picked', () async {
      final agent = await _agent(config: SessionConfig(agent: 'claude', model: 'm1'), profileId: 'p-gone');
      expect(agent.pickerData(_l10n).saved?.selected, isNull);
      agent.pick(_pick('claude'));
      expect((agent.profileId, agent.profileChanged), ('p-gone', false));
      agent.pick(_pick('claude', model: 'm2'));
      expect((agent.profileId, agent.profileChanged), (null, true));
    });

    test("can't be picked on a machine that lacks its agent or can't pass on its instructions", () async {
      final reason = (await _agent(takesInstructions: false)).pickerData(_l10n).saved!.blockedReason!;
      expect((reason(_reviewer), reason(_onCursor)), ('Update required', 'Not installed'));
      final fine = (await _agent()).pickerData(_l10n).saved!.blockedReason!;
      expect(fine(_reviewer), isNull);
    });
  });

  test('a mode changes the plain agent it is picked for', () async {
    final agent = await _agent();
    agent.pickerData(_l10n).mode!.onPick!('plan');
    expect(agent.config.permissionMode, 'plan');
    expect(agent.pickerData(_l10n).mode!.selected, 'plan');
  });

  test('says when the machine lacks the agent it runs on', () async {
    final data = (await _agent(config: SessionConfig(agent: 'cursor'))).pickerData(_l10n);
    expect(data.note, 'Cursor is not installed on this machine. Install it, then restart vicoa daemon to use it.');
    expect([for (final agent in data.agents) agent.id], ['claude', 'codex']);
  });
}
