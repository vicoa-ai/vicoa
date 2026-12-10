// Automatic FlutterFlow imports
import 'index.dart';
import 'package:flutter/material.dart';
// Begin custom action code
// DO NOT REMOVE OR MODIFY THE CODE ABOVE!

import '/backend/agent_catalog.dart' show CachedAgentEntry;

/// A machine's per-agent lists from GET /machines/{id}/agent-models: the
/// models each agent CLI offers there, each with what the CLI said about it
/// (efforts, default, "More models", an Antigravity id's effort; see
/// [CachedAgentEntry]), and, for agents whose source reported them, ACP
/// session modes (`{agentId: [{id,label}]}`). A daemon lists the agents it can
/// ask without a session itself; an ACP agent's list lands once one of its
/// sessions has run there or a probe filled it in. Both empty on any error or
/// when nothing is known yet, so the caller cleanly falls back to the static
/// catalog defaults.
class MachineAgentModelsCache {
  const MachineAgentModelsCache({this.models = const {}, this.modes = const {}});
  final Map<String, List<CachedAgentEntry>> models;
  final Map<String, List<Map<String, String>>> modes;
  bool get isEmpty => models.isEmpty && modes.isEmpty;
}

Map<String, List<CachedAgentEntry>> _parseModelLists(dynamic raw) {
  final out = <String, List<CachedAgentEntry>>{};
  if (raw is! Map) return out;
  raw.forEach((agent, entries) {
    if (entries is List) out[agent.toString()] = CachedAgentEntry.listFromJson(entries);
  });
  return out;
}

Map<String, List<Map<String, String>>> _parseModeLists(dynamic raw) {
  final out = <String, List<Map<String, String>>>{};
  if (raw is! Map) return out;
  raw.forEach((agent, entries) {
    if (entries is List) {
      out[agent.toString()] = [
        for (final m in entries)
          if (m is Map && m['id'] != null)
            {
              'id': m['id'].toString(),
              'label': (m['label'] ?? m['id']).toString(),
            },
      ];
    }
  });
  return out;
}

/// GET /machines/{id}/agent-models — see [MachineAgentModelsCache]. Lets the
/// new-session picker show real models (and modes) before a session starts.
///
/// `include_hidden`: this client lists the models an agent hides from its own
/// picker under "More models"; a build that can't is served without them.
Future<MachineAgentModelsCache> apiGetMachineAgentModels(String machineId) async {
  try {
    final result = await vicoaApiRequest(
        'get', '/api/v1/machines/$machineId/agent-models?include_hidden=true', null);
    if (result is Map) {
      return MachineAgentModelsCache(
        models: _parseModelLists(result['agent_models']),
        modes: _parseModeLists(result['agent_modes']),
      );
    }
  } catch (e) {
    debugPrint('apiGetMachineAgentModels($machineId): $e');
  }
  return const MachineAgentModelsCache();
}
