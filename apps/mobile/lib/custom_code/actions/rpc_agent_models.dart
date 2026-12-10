// Typed wrappers around the daemon RPCs that keep a machine's model lists
// current: `refresh-agent-models` (backend `vicoa/rpc/agent_models.py`) and
// `provider-probe` (`vicoa/rpc/provider_ops.py`). Both store what they learn
// in the machine's lists server-side before they answer, so a caller that
// sees something new refetches GET /machines/{id}/agent-models once.
//
// Daemon-reported failures throw `AgentModelsRpcException`; transport
// failures (an old daemon without the handler, a dropped link) surface as
// `RpcException` from the underlying WS layer.

import 'rpc_file_index.dart' show RpcCaller;

class AgentModelsRpcException implements Exception {
  AgentModelsRpcException(this.code);
  final String code;

  @override
  String toString() => 'AgentModelsRpcException($code)';
}

/// One agent's answer to `refresh-agent-models`.
class AgentModelsRefreshResult {
  const AgentModelsRefreshResult({required this.agent, this.installed, this.probed = false, this.modelCount = 0, this.error});
  final String agent;
  final bool? installed;

  /// The CLI ran (it changed since the last answer, or nothing was known).
  final bool probed;

  /// How many models it listed.
  final int modelCount;
  final String? error;

  /// The machine's stored list for this agent was just rewritten.
  bool get hasFreshList => probed && modelCount > 0;
}

/// Ask [machineId] to re-read its agent CLIs' model lists. Cheap when nothing
/// changed (the daemon checks each CLI's fingerprint first); a CLI that did
/// change is asked again, and its fresh list is stored before this returns.
Future<Map<String, AgentModelsRefreshResult>> rpcRefreshAgentModels({
  required RpcCaller call,
  required String machineId,
}) async {
  final result = await call(machineId, 'refresh-agent-models', const {});
  final err = result['error'];
  if (err is String) throw AgentModelsRpcException(err);
  final raw = result['agents'];
  final out = <String, AgentModelsRefreshResult>{};
  if (raw is! Map) return out;
  raw.forEach((key, value) {
    if (value is! Map) return;
    final agent = key.toString();
    final models = value['models'];
    final installed = value['installed'];
    final error = value['error'];
    out[agent] = AgentModelsRefreshResult(
      agent: agent,
      installed: installed is bool ? installed : null,
      probed: value['probed'] == true,
      modelCount: models is List ? models.length : 0,
      error: error is String ? error : null,
    );
  });
  return out;
}

/// Start [providerId] once on [machineId] and run its session handshake,
/// which stores the models (and efforts) it reports in the machine's lists.
/// Slow: an agent's cold start. True when the probe worked; a probe that
/// fails still answers, with the failure in `ok`/`stage`/`error`.
Future<bool> rpcProbeProvider({
  required RpcCaller call,
  required String machineId,
  required String providerId,
}) async {
  final result = await call(machineId, 'provider-probe', {'provider_id': providerId});
  final err = result['error'];
  if (err is String && result['stage'] is! String) throw AgentModelsRpcException(err);
  return result['ok'] == true;
}
