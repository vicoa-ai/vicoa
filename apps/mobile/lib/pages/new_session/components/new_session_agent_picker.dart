import '/backend/agent_catalog.dart';
import '/components/agent_model_picker/agent_picker_data.dart';
import '/custom_code/utils/machine_agents.dart';
import '/l10n/app_localizations.dart';
import '/pages/new_session/new_session_model.dart';

AgentPickerData? newSessionPickerData(AppLocalizations l10n, NewSessionModel model) {
  final base = model.agentCatalog;
  final catalog = model.pickerCatalog;
  if (base == null || catalog == null) return null;
  final agents = machineAgents(base, catalog, model.getSelectedMachine());
  final selected = agents.entryOf(model.selectedAgentType ?? 'claude');
  PickerAgent run(AgentEntry entry) => agentRun(catalog, entry, model.storedConfigFor(entry.id), listsSettled: model.agentModelsSettled, defaultEffortLabel: l10n.agentConfigEffortDefault);
  // Over the stored config, not the reconciled one: a model the machine's lists
  // don't name yet is not replaced by a fallback.
  void store(String agentId, SessionConfig Function(SessionConfig stored) change) => model.setSessionConfig(change(model.storedConfigFor(agentId)));
  return AgentPickerData(
    current: run(selected),
    agents: [for (final entry in agents.installed) run(entry)],
    onPick: (pick) {
      if (pick.agentId == selected.id && pick.model == null && pick.effort == null) return;
      store(pick.agentId, (stored) => stored.merged(model: pick.model, effort: pick.effort));
    },
    mode: startModeChoice(
      l10n,
      catalog.agentById(selected.id),
      model.sessionConfig ?? model.storedConfigFor(selected.id),
      ({permissionMode, opencodeMode}) => store(selected.id, (stored) => stored.merged(permissionMode: permissionMode, opencodeMode: opencodeMode)),
    ),
    note: agents.isMissing(selected.id) ? notInstalledNote(l10n, selected.label) : null,
  );
}
