/// What an agent runs with once the user picks it, or another model of it, in
/// a running chat. Twin of the web's `lib/agent-switch.ts`.
library;

import 'package:collection/collection.dart';

import '/custom_code/utils/run_with.dart' show LeftAgent;
import 'agent_catalog.dart';
import 'agent_modes.dart';
import 'run_settings.dart';

/// What it ran with here before, else what a new session would start it on.
RunSettings settingsForAgent(
  String agentId, {
  required AgentCatalog catalog,
  required bool listsSettled,
  required LeftAgent? left,
  required SessionConfig? lastUsed,
  required RunSettings switchingFrom,
}) {
  final config = left == null ? lastUsed ?? SessionConfig(agent: agentId) : SessionConfig(agent: agentId).merged(model: left.settings.model, effort: left.settings.effort);
  final run = config.reconcileAgainst(catalog, keepUnlistedModel: !listsSettled);
  final agent = catalog.agentById(agentId);
  final ownMode = left != null && left.modeAfter == switchingFrom.mode ? left.settings.mode : null;
  return RunSettings(
    agent: agentId,
    model: run.model,
    effort: run.effort,
    mode: ownMode ?? (agent == null ? null : modeAfterSwitch(switchingFrom, agent, run.model)),
  );
}

RunSettings pickForRunningAgent(RunSettings settings, RunSettings picked, CatalogAgent? agent) {
  final model = picked.model ?? settings.model;
  final effort = picked.effort ?? settings.effort;
  final isPick = picked.model != null || picked.effort != null;
  return RunSettings(agent: settings.agent, model: model, effort: agent != null && model != null && isPick ? effortAfterSwitch(agent, model, effort) : effort, mode: settings.mode);
}

RunSettings pickForOtherAgent(RunSettings settings, RunSettings pick, CatalogAgent? agent) {
  final next = settings.withChanges(pick);
  final modelId = next.model;
  if (agent == null || modelId == null) return next;
  final model = agent.models?.firstWhereOrNull((model) => model.id == modelId);
  final takesMode = takeoverModes(agent, modelId).any((mode) => mode.id == next.mode);
  return RunSettings(
    agent: next.agent,
    model: modelId,
    effort: effortAfterSwitch(agent, modelId, next.effort) ?? defaultEffortFor(agent, model),
    mode: takesMode ? next.mode : modeAfterSwitch(next, agent, modelId),
  );
}
