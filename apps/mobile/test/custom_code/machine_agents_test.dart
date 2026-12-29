import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/custom_code/actions/api_get_machine_agent_models.dart';
import 'package:vicoa/custom_code/utils/machine_agents.dart';

final _base = AgentCatalog.fromJson({
  'version': 'test',
  'agents': [
    {
      'id': 'claude',
      'label': 'Claude Code',
      'models': [
        {'id': 'opus', 'label': 'Opus', 'is_default': true},
      ],
    },
    {'id': 'cursor', 'label': 'Cursor'},
    {'id': 'codex', 'label': 'Codex'},
  ],
});

Map<String, dynamic> _machine(Map<String, bool> available, {Map<String, String> labels = const {}}) => {
      'machine_id': 'm1',
      'metadata': {'available_agents': available, 'agent_labels': labels},
    };

List<String> _ids(List<AgentEntry> entries) => [for (final entry in entries) entry.id];

void main() {
  group('machineAgents', () {
    test('splits the agents by what the machine has, each part in catalog order', () {
      final agents = machineAgents(_base, _base, _machine({'codex': true, 'claude': true, 'cursor': false}));
      expect(_ids(agents.installed), ['claude', 'codex']);
      expect(_ids(agents.missing), ['cursor']);
    });

    test('takes a machine that does not say to have them all', () {
      final agents = machineAgents(_base, _base, {'machine_id': 'm1'});
      expect(_ids(agents.installed), ['claude', 'cursor', 'codex']);
      expect(agents.missing, isEmpty);
    });

    test('adds the agents only the machine knows, named as it names them', () {
      final agents = machineAgents(_base, _base, _machine({'qwen-code': true, 'my-agent': true}, labels: {'qwen-code': 'Qwen'}));
      expect(agents.installed, [(id: 'my-agent', label: 'My Agent'), (id: 'qwen-code', label: 'Qwen')]);
    });

    test('leaves out one its lists still name after it left the config', () {
      const lists = MachineAgentModelsCache(models: {
        'removed': [CachedAgentEntry(id: 'x', label: 'X')],
      });
      final machine = _machine({'claude': true});
      final agents = machineAgents(_base, machineCatalog(_base, machine, lists), machine);
      expect(_ids([...agents.installed, ...agents.missing]), isNot(contains('removed')));
    });
  });

  group('agentRun', () {
    const claude = (id: 'claude', label: 'Claude Code');

    test('is on the model it was last used with', () {
      final run = agentRun(_base, claude, SessionConfig(agent: 'claude', model: 'opus'), listsSettled: true);
      expect(run.modelLabel, 'Opus');
    });

    test('keeps a model no list names until the lists are in', () {
      final config = SessionConfig(agent: 'claude', model: 'newer');
      expect(agentRun(_base, claude, config, listsSettled: false).model, 'newer');
      expect(agentRun(_base, claude, config, listsSettled: true).model, 'opus');
    });

    test('has no models for an agent nothing describes', () {
      expect(agentRun(_base, (id: 'x', label: 'X'), null, listsSettled: true).models, isEmpty);
    });
  });
}
