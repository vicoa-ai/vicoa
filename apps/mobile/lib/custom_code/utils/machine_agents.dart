/// Which agents a machine can run, and what a picker offers for each. Twin of
/// the web's `lib/machine-agents.ts`.
library;

import 'package:collection/collection.dart';

import '/backend/agent_catalog.dart';
import '/custom_code/actions/api_get_machine_agent_models.dart' show MachineAgentModelsCache;
import 'machine_utils.dart';

typedef AgentEntry = ({String id, String label});

/// [base] with the machine's own lists merged in, plus an entry for each agent
/// only that machine knows.
AgentCatalog machineCatalog(AgentCatalog base, dynamic machine, MachineAgentModelsCache lists) =>
    catalogWithCachedModels(base, lists.models, cachedModes: lists.modes, agentLabels: parseAgentLabels(machine));

class MachineAgents {
  const MachineAgents({required this.installed, required this.missing});
  final List<AgentEntry> installed;
  final List<AgentEntry> missing;

  AgentEntry entryOf(String agentId) => [...installed, ...missing].firstWhereOrNull((entry) => entry.id == agentId) ?? (id: agentId, label: customAgentLabel(agentId));

  bool isMissing(String agentId) => missing.any((entry) => entry.id == agentId);
}

/// [catalog] is [base] as [machineCatalog] fills it in. A machine that doesn't
/// say what it has is taken to have everything.
MachineAgents machineAgents(AgentCatalog base, AgentCatalog catalog, dynamic machine) {
  final available = parseAvailableAgents(machine);
  final labels = parseAgentLabels(machine);
  String customLabel(String id) => switch (labels[id]) { final label? when label.isNotEmpty => label, _ => customAgentLabel(id) };
  final unlisted = [for (final id in available?.keys ?? const <String>[]) if (catalog.agentById(id) == null) id]..sort();
  final entries = <AgentEntry>[
    for (final agent in catalog.agents)
      // The lists outlive a provider removed from the machine's config.
      if (base.agentById(agent.id) != null || available == null || available.containsKey(agent.id)) (id: agent.id, label: agent.label),
    for (final id in unlisted) (id: id, label: customLabel(id)),
  ];
  bool isInstalled(AgentEntry entry) => available == null || available[entry.id] == true;
  return MachineAgents(installed: entries.where(isInstalled).toList(), missing: entries.where((entry) => !isInstalled(entry)).toList());
}

/// The agent as a picker offers it, on the model and effort of [config].
PickerAgent agentRun(AgentCatalog catalog, AgentEntry entry, SessionConfig? config, {required bool listsSettled, String defaultEffortLabel = 'Default'}) {
  final agent = catalog.agentById(entry.id);
  if (agent == null) return PickerAgent(id: entry.id, label: entry.label);
  final run = (config ?? SessionConfig(agent: entry.id)).reconcileAgainst(catalog, keepUnlistedModel: !listsSettled);
  return pickerAgent(agent, model: run.model, effort: run.effort, label: entry.label, offerDefaultEffort: true, defaultEffortLabel: defaultEffortLabel);
}
