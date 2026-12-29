import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';

import '/backend/agent_catalog.dart';
import '/components/agent_model_picker/agent_picker_data.dart';
import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/machine_agents.dart';
import '/custom_code/utils/machine_utils.dart';
import '/l10n/app_localizations.dart';

/// The agent an automation runs on: a plain one with its settings, or a saved
/// agent, which a run takes as it is when it fires. The rules of the web's
/// `automation/components/agent-fields.tsx`.
class AutomationAgent extends ChangeNotifier {
  AutomationAgent({required this.base, required SessionConfig config, String? profileId})
      : _config = config,
        _profileId = profileId,
        _initialProfileId = profileId;

  final AgentCatalog base;
  final String? _initialProfileId;
  SessionConfig _config;
  String? _profileId;
  String? _machineId;
  dynamic _machine;
  String? _listsFor;
  actions.MachineAgentModelsCache _lists = const actions.MachineAgentModelsCache();
  List<dynamic> _profiles = const [];
  Map<String, String> _teamNames = const {};
  final Map<String, SessionConfig> _leftWith = {};
  String? _agentBeforeSaved;
  bool _disposed = false;

  /// What an automation stores. It names a model as picked, listed or not:
  /// only the machine's own lists can tell what a run can't take.
  SessionConfig get config => _config;

  String? get profileId => _profileId;

  /// A link this app couldn't resolve (an archived agent, a list that didn't
  /// load) is only dropped by picking something else.
  bool get profileChanged => _profileId != _initialProfileId;

  Map<dynamic, dynamic>? get savedAgent => _profileId == null ? null : _profiles.whereType<Map>().firstWhereOrNull((profile) => profileIdOf(profile) == _profileId);

  bool get listsLoaded => _machineId != null && _listsFor == _machineId;

  AgentCatalog get catalog => listsLoaded ? catalogForAutomations(machineCatalog(base, _machine, _lists)) : base;

  /// What a run started now would send.
  SessionConfig get run => switch (savedAgent) {
        // A run gets the saved model even if this machine doesn't list it.
        final saved? => _configOf(saved).reconcileAgainst(catalog, keepUnlistedModel: true),
        null => _reconciled(_config),
      };

  SessionConfig _reconciled(SessionConfig config) => config.reconcileAgainst(catalog, keepUnlistedModel: !listsLoaded);

  SessionConfig _configOf(Map<dynamic, dynamic> profile) {
    final config = profile['config'];
    return SessionConfig.fromJson({if (config is Map) ...Map<String, dynamic>.from(config), 'agent': profile['agent']?.toString() ?? ''});
  }

  /// [machine] is null while the machine list hasn't named [id].
  void setMachine(String? id, dynamic machine) {
    _machine = machine;
    final changed = id != _machineId;
    _machineId = id;
    notifyListeners();
    if (changed && id != null) _loadLists(id);
  }

  Future<void> _loadLists(String id) async {
    final lists = await actions.apiGetMachineAgentModels(id);
    if (_disposed || _machineId != id) return;
    _lists = lists;
    _listsFor = id;
    notifyListeners();
  }

  Future<void> loadSavedAgents() async {
    final profiles = await actions.apiListAgentProfiles();
    if (_disposed || profiles == null) return;
    _profiles = profiles;
    notifyListeners();
    if (!profiles.whereType<Map>().any((profile) => (profile['team_id']?.toString() ?? '').isNotEmpty)) return;
    final teams = await actions.apiListTeams();
    if (_disposed || teams == null) return;
    _teamNames = {for (final team in teams.whereType<Map>()) if (team['id'] != null) team['id'].toString(): team['name']?.toString() ?? ''};
    notifyListeners();
  }

  void pick(RunPick pick) {
    final run = this.run;
    final saved = savedAgent;
    final sameAgent = pick.agentId == run.agent;
    if (saved == null && sameAgent && pick.model == null && pick.effort == null) return;
    final previous = saved != null ? (_leftWith[pick.agentId] ?? (sameAgent ? run : null)) : (sameAgent ? run : _leftWith[pick.agentId]);
    if (saved == null) _leftWith[run.agent] = run;
    _profileId = null;
    _config = _reconciled((previous ?? SessionConfig(agent: pick.agentId)).merged(model: pick.model, effort: pick.effort));
    notifyListeners();
  }

  /// Null leaves the saved agent for the plain one it was picked over.
  void pickSaved(Map<dynamic, dynamic>? profile) {
    if (profile == null) {
      if (savedAgent != null) pick((agentId: _agentBeforeSaved ?? run.agent, model: null, effort: null));
      return;
    }
    if (savedAgent == null) {
      final run = this.run;
      _leftWith[run.agent] = run;
      _agentBeforeSaved = run.agent;
    }
    _profileId = profileIdOf(profile);
    _config = _configOf(profile);
    notifyListeners();
  }

  void pickMode({String? permissionMode, String? opencodeMode}) {
    _config = _reconciled(run.merged(permissionMode: permissionMode, opencodeMode: opencodeMode));
    notifyListeners();
  }

  AgentPickerData pickerData(AppLocalizations l10n) {
    final catalog = this.catalog;
    final run = this.run;
    final saved = savedAgent;
    final agents = machineAgents(base, catalog, _machine);
    PickerAgent shown(AgentEntry entry, SessionConfig? config, {required bool listsSettled}) => agentRun(catalog, entry, config, listsSettled: listsSettled, defaultEffortLabel: l10n.agentConfigEffortDefault);
    String? blockedReason(Map<dynamic, dynamic> profile) {
      final hasInstructions = (profile['system_prompt']?.toString() ?? '').trim().isNotEmpty;
      if (hasInstructions && !machineSupportsSystemPrompt(_machine)) return l10n.agentConfigUpdateRequired;
      return agents.isMissing(profile['agent']?.toString() ?? '') ? l10n.agentConfigNotInstalled : null;
    }

    return AgentPickerData(
      current: shown(agents.entryOf(run.agent), run, listsSettled: listsLoaded && saved == null),
      agents: [for (final entry in agents.installed) shown(entry, _leftWith[entry.id], listsSettled: listsLoaded)],
      onPick: pick,
      saved: SavedAgentChoice(profiles: _profiles, selected: saved, onPick: pickSaved, teamNames: _teamNames, blockedReason: blockedReason),
      mode: saved == null ? startModeChoice(l10n, catalog.agentById(run.agent), run, pickMode) : null,
      note: agents.isMissing(run.agent) ? notInstalledNote(l10n, agents.entryOf(run.agent).label) : null,
    );
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
