import '/backend/agent_catalog.dart';

final AgentCatalog _catalog = agentCatalogFallback();

/// What changes about the agent of [instance] when the live row [frame] names
/// another one, or null when it is the same. The frame has no name for it, only
/// the id its session was configured with.
Map<String, dynamic>? agentChangeIn(Map<dynamic, dynamic> instance, Map<dynamic, dynamic> frame) {
  final known = instance['agent_type_id'] ?? instance['user_agent_id'];
  final now = frame['user_agent_id'];
  if (known == null || now == null || '$known' == '$now') return null;
  final config = frame['session_config'];
  final agent = config is Map ? config['agent'] : null;
  return {
    'agent_type_id': now,
    if (agent is String && agent.isNotEmpty) 'agent_type_name': _catalog.agentById(agent)?.label ?? customAgentLabel(agent),
  };
}
