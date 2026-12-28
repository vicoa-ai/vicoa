import 'dart:math' as math;

import 'package:collection/collection.dart';

import 'agent_catalog.dart';
import 'run_settings.dart';

/// How much an agent may do without being asked, by mode id.
const Map<String, int> _freedom = {
  'plan': 0,
  'readOnly': 0,
  'default': 1,
  'agent': 1,
  'build': 1,
  'acceptEdits': 2,
  'autoEdit': 2,
  'auto': 3,
  'bypassPermissions': 4,
  'yolo': 4,
};

/// `ask` answers questions only in Cursor, and works with approvals in Codex.
int? _freedomOf(String? agentId, String? mode) => mode == 'ask' ? (agentId == 'codex' ? 1 : 0) : _freedom[mode];

/// The modes a new session of [agent] on [modelId] can start in.
List<CatalogEnumEntry> startModes(CatalogAgent? agent, String? modelId) {
  if (agent == null) return const [];
  if (agent.modes.isNotEmpty) return agent.modes;
  final optIns = agent.models?.firstWhereOrNull((model) => model.id == modelId)?.permissionModes ?? const <String>[];
  return [for (final mode in agent.permissionModes) if (!mode.optIn || optIns.contains(mode.id)) mode];
}

/// The modes [agent] can take a running chat over in.
List<CatalogEnumEntry> takeoverModes(CatalogAgent? agent, String? modelId) {
  // With live modes, `optIn` only marks what machines too old to switch agents
  // don't take.
  if (agent != null && agent.livePermissionModes && agent.modes.isEmpty) return agent.permissionModes;
  return startModes(agent, modelId);
}

/// The freest mode of [to] that allows no more than [from] did, else its
/// strictest.
String? modeAfterSwitch(RunSettings from, CatalogAgent to, String? modelId) {
  final modes = takeoverModes(to, modelId);
  final allowed = _freedomOf(from.agent, from.mode) ?? 1;
  // Codex's own default is whatever its config.toml says, so nobody can tell
  // how much that allows.
  final hasOwnAsk = to.id == 'codex' && modes.any((mode) => mode.id == 'ask');
  final known = {
    for (final mode in modes)
      if (!(hasOwnAsk && mode.id == 'default'))
        if (_freedomOf(to.id, mode.id) case final freedom?) mode.id: freedom,
  };
  if (known.isEmpty) return (modes.firstWhereOrNull((mode) => mode.isDefault) ?? modes.firstOrNull)?.id;
  final within = known.values.where((freedom) => freedom <= allowed);
  final wanted = within.isNotEmpty ? within.reduce(math.max) : known.values.reduce(math.min);
  final candidates = [for (final MapEntry(:key, :value) in known.entries) if (value == wanted) key];
  return candidates.contains(from.mode) ? from.mode : candidates.first;
}
