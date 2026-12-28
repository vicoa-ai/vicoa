import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/components/agent_model_picker/agent_picker_data.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';
import 'package:vicoa/l10n/app_localizations_en.dart';
import 'package:vicoa/pages/new_session/components/new_session_agent_picker.dart';
import 'package:vicoa/pages/new_session/new_session_model.dart';

final _catalog = AgentCatalog.fromJson({
  'version': 'test',
  'agents': [
    {
      'id': 'claude',
      'label': 'Claude Code',
      'models': [
        {'id': 'opus', 'label': 'Opus', 'is_default': true},
        {'id': 'haiku', 'label': 'Haiku', 'efforts': ['low'], 'permission_modes': ['bypassPermissions']},
      ],
      'thinking_efforts': [
        {'id': 'low', 'label': 'Low', 'is_default': true},
        {'id': 'high', 'label': 'High'},
        {'id': 'max', 'label': 'Max'},
      ],
      'permission_modes': [
        {'id': 'auto', 'label': 'Auto', 'is_default': true},
        {'id': 'plan', 'label': 'Plan'},
        {'id': 'bypassPermissions', 'label': 'Bypass', 'opt_in': true},
      ],
    },
    {
      'id': 'opencode',
      'label': 'OpenCode',
      'models': [
        {'id': 'default', 'label': 'Default', 'is_default': true},
        {'id': 'big', 'label': 'Big'},
      ],
      'modes': [
        {'id': 'build', 'label': 'Build', 'is_default': true},
        {'id': 'plan', 'label': 'Plan'},
      ],
    },
    {'id': 'cursor', 'label': 'Cursor'},
  ],
});

NewSessionModel _model({String agent = 'claude'}) => NewSessionModel()
  ..machines = <dynamic>[
    {
      'machine_id': 'mini',
      'metadata': {
        'available_agents': {'claude': true, 'opencode': true, 'cursor': false},
      },
    },
  ]
  ..slashCommandRpc = ((machineId, method, params) async => {'commands': <Object?>[]})
  ..selectedMachineId = 'mini'
  ..agentCatalog = _catalog
  ..selectedAgentType = agent;

AgentPickerData _data(NewSessionModel model) => newSessionPickerData(AppLocalizationsEn(), model)!;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    kEnableDebugLogging = false;
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
  });

  test("offers the machine's agents", () {
    final data = _data(_model());
    expect([for (final agent in data.agents) agent.label], ['Claude Code', 'OpenCode']);
    expect((data.current.modelLabel, data.current.effortText, data.saved, data.note), ('Opus', 'Low', null, null));
  });

  test('says when the machine lacks the selected agent', () {
    expect(_data(_model(agent: 'cursor')).note, startsWith('Cursor is not installed on this machine.'));
  });

  test('every agent keeps its own choices', () {
    final model = _model();
    _data(model).onPick!((agentId: 'claude', model: 'haiku', effort: null));
    _data(model).onPick!((agentId: 'opencode', model: 'big', effort: null));
    expect(model.selectedAgentType, 'opencode');
    expect(_data(model).current.modelLabel, 'Big');
    _data(model).onPick!((agentId: 'claude', model: null, effort: null));
    expect(_data(model).current.modelLabel, 'Haiku');
  });

  test('an effort the picked model lacks comes back with a model that has it', () {
    final model = _model();
    _data(model).onPick!((agentId: 'claude', model: null, effort: 'max'));
    expect(_data(model).current.effortText, 'Max');
    _data(model).onPick!((agentId: 'claude', model: 'haiku', effort: null));
    expect(_data(model).current.effortText, 'Low');
    _data(model).onPick!((agentId: 'claude', model: 'opus', effort: null));
    expect(_data(model).current.effortText, 'Max');
  });

  test('offers the modes the model takes, and the ones of an agent that has its own', () {
    final model = _model();
    expect([for (final mode in _data(model).mode!.modes) mode.id], ['auto', 'plan']);
    _data(model).onPick!((agentId: 'claude', model: 'haiku', effort: null));
    expect([for (final mode in _data(model).mode!.modes) mode.id], ['auto', 'plan', 'bypassPermissions']);
    _data(model).mode!.onPick!('plan');
    expect(model.sessionConfig!.permissionMode, 'plan');

    _data(model).onPick!((agentId: 'opencode', model: null, effort: null));
    expect((_data(model).mode!.label, _data(model).mode!.selected), ('Mode', 'build'));
    _data(model).mode!.onPick!('plan');
    expect(model.sessionConfig!.opencodeMode, 'plan');
  });
}
