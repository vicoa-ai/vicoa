/// What a model picker offers for an agent: each model's efforts, the effort
/// a model starts on, and the rows of the model list itself.
///
/// The efforts and grouping come from what a machine's agent CLI reported
/// (backend `protocol/agent_models.py`, merged into the catalog by
/// [catalogWithCachedModels]); the catalog's agent-level lists stand in where
/// it said nothing. Mirrors the "Efforts" part of the web's agent-catalog.ts.
library;

import 'package:collection/collection.dart';

import 'agent_catalog.dart';

/// Labels for effort ids no agent-level list names (a CLI adds them first).
const Map<String, String> effortLabels = {
  'max': 'Max',
  'ultra': 'Ultra',
  'xhigh': 'Extra High',
  'high': 'High',
  'medium': 'Medium',
  'low': 'Low',
  'minimal': 'Minimal',
  'none': 'None',
  'off': 'Off',
};

/// Low to high, for ordering a model's efforts and finding the nearest one.
const List<String> _effortOrder = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'ultra', 'max'];

int? _rank(String id) {
  final index = _effortOrder.indexOf(id);
  return index < 0 ? null : index;
}

/// Whether [agentId] carries its effort in `reasoning_effort` (Codex) rather
/// than `thinking_effort` (every other agent).
bool usesReasoningEffort(String agentId) => agentId == 'codex';

/// The catalog's agent-level effort list for [agent]: Codex's reasoning
/// efforts, everyone else's thinking efforts. Empty for an agent the catalog
/// has no list for (OpenCode, the ACP agents).
List<CatalogEnumEntry> agentEffortList(CatalogAgent agent) => usesReasoningEffort(agent.id) ? agent.reasoningEfforts : agent.thinkingEfforts;

/// Display label for an effort id: the agent's own, else a generic one.
String effortLabel(String id, [CatalogAgent? agent]) {
  final own = agent == null ? null : agentEffortList(agent).firstWhereOrNull((e) => e.id == id)?.label;
  if (own != null && own.isNotEmpty) return own;
  final known = effortLabels[id];
  if (known != null) return known;
  return id.split(RegExp(r'[-_]')).where((part) => part.isNotEmpty).map((part) => '${part[0].toUpperCase()}${part.substring(1)}').join(' ');
}

/// A model's effort ids in the direction the agent's list reads (Claude top
/// down, Codex bottom up), so a new id lands where it belongs. Without an
/// agent-level list the CLI's own order stands.
List<String> _orderEfforts(List<String> ids, List<CatalogEnumEntry> agentList) {
  final unique = <String>[];
  for (final id in ids) {
    if (!unique.contains(id)) unique.add(id);
  }
  final first = agentList.length > 1 ? _rank(agentList.first.id) : null;
  final last = agentList.length > 1 ? _rank(agentList.last.id) : null;
  if (first == null || last == null) return unique;
  final sign = first > last ? -1 : 1;
  // Each id has its own rank, so the sort has no ties to keep in order.
  final ranked = unique.where((id) => _rank(id) != null).toList()..sort((a, b) => sign * (_rank(a)! - _rank(b)!));
  return [...ranked, ...unique.where((id) => _rank(id) == null)];
}

/// The efforts to offer for [model]: the ones its CLI reported when the
/// machine said (an empty list means the model has none), else the catalog's
/// agent-level list with the model's opt-ins.
List<CatalogEnumEntry> effortChoices(CatalogAgent agent, CatalogModel? model) {
  final agentList = agentEffortList(agent);
  final reported = model?.efforts;
  if (reported != null) {
    return [for (final id in _orderEfforts(reported, agentList)) CatalogEnumEntry(id: id, label: effortLabel(id, agent))];
  }
  final optIns = (model?.thinkingEfforts ?? const <String>[]).toSet();
  return agentList.where((e) => !e.optIn || optIns.contains(e.id)).toList();
}

/// [target] if offered, else the offered effort closest to it (the lower on
/// a tie); the first one for an id with no known rank.
String? nearestEffort(String target, List<String> ids) {
  if (ids.isEmpty) return null;
  if (ids.contains(target)) return target;
  final want = _rank(target);
  if (want == null) return ids.first;
  String? best;
  var bestRank = 0;
  int? bestDistance;
  for (final id in ids) {
    final rank = _rank(id);
    if (rank == null) continue;
    final distance = (rank - want).abs();
    if (bestDistance == null || distance < bestDistance || (distance == bestDistance && rank < bestRank)) {
      best = id;
      bestRank = rank;
      bestDistance = distance;
    }
  }
  return best ?? ids.first;
}

/// The effort a new session of [model] starts on: what the agent itself
/// starts the model on (Codex reports it), else the catalog's choice for the
/// agent, moved to the nearest effort the model takes. Null for an agent with
/// no catalog list (OpenCode, the ACP agents): their own default stands and
/// no effort is sent.
String? defaultEffortFor(CatalogAgent agent, CatalogModel? model) {
  final agentList = agentEffortList(agent);
  if (agentList.isEmpty) return null;
  final choices = effortChoices(agent, model).map((e) => e.id).toList();
  final wanted = model?.defaultEffort ?? model?.defaultThinkingEffort ?? (agentList.firstWhereOrNull((e) => e.isDefault) ?? agentList.first).id;
  return nearestEffort(wanted, choices);
}

/// One effort of a model whose ids carry their effort: picking it picks
/// [modelId].
class FamilyEffortChoice {
  const FamilyEffortChoice({required this.id, required this.label, required this.modelId});
  final String id;
  final String label;
  final String modelId;

  @override
  bool operator ==(Object other) => other is FamilyEffortChoice && other.id == id && other.label == label && other.modelId == modelId;

  @override
  int get hashCode => Object.hash(id, label, modelId);

  @override
  String toString() => 'FamilyEffortChoice($id, $label, $modelId)';
}

/// For an agent whose model ids carry their effort (Antigravity's
/// `gemini-3.8-flash-high`): the efforts of [modelId]'s family, highest
/// first, each with the id that picks it. Empty when the model has no family
/// or only one effort.
List<FamilyEffortChoice> familyEffortChoices(CatalogAgent agent, String? modelId) {
  final models = agent.models ?? const <CatalogModel>[];
  final family = models.firstWhereOrNull((m) => m.id == modelId)?.family;
  if (family == null) return const [];
  final members = models.where((m) => m.family == family && m.effort != null).toList();
  if (members.length < 2) return const [];
  // Highest first; ids of the same rank (or none) keep the list's order.
  final order = {for (var i = 0; i < members.length; i++) members[i].id: i};
  members.sort((a, b) {
    final byRank = (_rank(b.effort!) ?? -1) - (_rank(a.effort!) ?? -1);
    return byRank != 0 ? byRank : order[a.id]! - order[b.id]!;
  });
  return [for (final m in members) FamilyEffortChoice(id: m.effort!, label: effortLabel(m.effort!, agent), modelId: m.id)];
}

/// One row of a model picker.
class PickerModel {
  const PickerModel({required this.id, required this.label});
  final String id;
  final String label;

  @override
  bool operator ==(Object other) => other is PickerModel && other.id == id && other.label == label;

  @override
  int get hashCode => Object.hash(id, label);

  @override
  String toString() => 'PickerModel($id, $label)';
}

/// The rows a model picker shows: one per model, except that a family of ids
/// differing only in their effort is one row (labelled without the effort,
/// which gets its own picker, see [familyEffortChoices]). A family row stands
/// for the selected member when it holds it, else the member at the current
/// effort, the agent's default or the first. Rows keep the list's order.
List<PickerModel> pickerModels(CatalogAgent? agent, String? currentModelId) {
  final models = agent?.models ?? const <CatalogModel>[];
  final currentEffort = models.firstWhereOrNull((m) => m.id == currentModelId)?.effort;
  final out = <PickerModel>[];
  final seenFamilies = <String>{};
  for (final m in models) {
    final family = m.family;
    if (family == null) {
      out.add(PickerModel(id: m.id, label: m.label));
      continue;
    }
    if (!seenFamilies.add(family)) continue;
    final members = models.where((x) => x.family == family).toList();
    final pick = members.firstWhereOrNull((x) => x.id == currentModelId) ??
        (currentEffort == null ? null : members.firstWhereOrNull((x) => x.effort == currentEffort)) ??
        members.firstWhereOrNull((x) => x.isDefault) ??
        members.first;
    out.add(PickerModel(id: pick.id, label: m.familyLabel ?? family));
  }
  return out;
}

/// The model to ask an agent for, or null to leave it to the agent.
String? modelToAskFor(String? agentId, String? model) {
  final takesAnyId = agentId == 'claude' || agentId == 'codex';
  return !takesAnyId && isDeferModelId(model) ? null : model;
}

class PickerEffort {
  const PickerEffort({required this.id, required this.label, this.modelId});

  /// Empty leaves the effort to the agent.
  final String id;
  final String label;

  /// Picking it means switching to this model id (see [familyEffortChoices]).
  final String? modelId;

  @override
  bool operator ==(Object other) => other is PickerEffort && other.id == id && other.label == label && other.modelId == modelId;

  @override
  int get hashCode => Object.hash(id, label, modelId);

  @override
  String toString() => 'PickerEffort($id, $label, $modelId)';
}

/// An agent as a picker offers it, with what it would run on if picked.
class PickerAgent {
  const PickerAgent({required this.id, required this.label, this.models = const [], this.model, this.efforts = const [], this.effort});

  final String id;
  final String label;
  final List<PickerModel> models;
  final String? model;
  final List<PickerEffort> efforts;
  final String? effort;

  String get modelLabel {
    if (model == null || isDeferModelId(model)) return label;
    return models.firstWhereOrNull((entry) => entry.id == model)?.label ?? model!;
  }

  String? get effortText => effort == null ? null : efforts.firstWhereOrNull((entry) => entry.id == effort)?.label;
}

/// [offerDefaultEffort] offers to leave the effort to an agent that has no list
/// of its own; [defaultEffortLabel] names that choice.
PickerAgent pickerAgent(CatalogAgent agent, {String? model, String? effort, String? label, bool offerDefaultEffort = false, String defaultEffortLabel = 'Default'}) {
  final models = pickerModels(agent, model);
  final family = familyEffortChoices(agent, model);
  if (family.isNotEmpty) {
    return PickerAgent(
      id: agent.id,
      label: label ?? agent.label,
      models: models,
      model: model,
      efforts: [for (final choice in family) PickerEffort(id: choice.id, label: choice.label, modelId: choice.modelId)],
      effort: family.firstWhereOrNull((choice) => choice.modelId == model)?.id,
    );
  }
  final choices = [for (final choice in effortChoices(agent, agent.models?.firstWhereOrNull((entry) => entry.id == model))) PickerEffort(id: choice.id, label: choice.label)];
  // An effort without a rank goes last.
  mergeSort(choices, compare: (a, b) => (_rank(b.id) ?? -1) - (_rank(a.id) ?? -1));
  final agentDecides = offerDefaultEffort && choices.isNotEmpty && agentEffortList(agent).isEmpty;
  return PickerAgent(
    id: agent.id,
    label: label ?? agent.label,
    models: models,
    model: model,
    efforts: [if (agentDecides) PickerEffort(id: '', label: defaultEffortLabel), ...choices],
    effort: effort ?? (agentDecides ? '' : null),
  );
}

String? effortAfterSwitch(CatalogAgent agent, String modelId, String? effort) {
  if (effort == null || effort.isEmpty) return null;
  final model = agent.models?.firstWhereOrNull((entry) => entry.id == modelId);
  return nearestEffort(effort, [for (final choice in effortChoices(agent, model)) choice.id]);
}

/// The effort is set where the model id carries it.
({String model, String? effort}) modelName(CatalogAgent? agent, String modelId) {
  // A session lists what it can switch to now, which may leave out what it ran on.
  final known = [...?agent?.models, ...?_builtInCatalog.agentById(agent?.id ?? '')?.models];
  final entry = known.firstWhereOrNull((model) => model.id == modelId);
  if (entry == null) return (model: modelId, effort: null);
  final family = entry.family;
  final effort = entry.effort;
  if (family == null || effort == null) return (model: entry.label, effort: null);
  return (model: entry.familyLabel ?? family, effort: effortLabel(effort, agent));
}

final AgentCatalog _builtInCatalog = agentCatalogFallback();
