import '/backend/agent_catalog.dart';

String _normalize(String name) => name.toLowerCase().replaceAll(RegExp('[^a-z0-9]'), '');

final Map<String, String> _idByName = {
  for (final agent in agentCatalogFallback().agents) ...{_normalize(agent.id): agent.id, _normalize(agent.label): agent.id},
};

/// The agent id to ask a machine's `scan-commands` for: the session's configured
/// one, else one from its display name. A name that matches no agent gives an id
/// with no list, never Claude's; null when there is neither. Twin of the web's
/// `lib/command-agent.ts`.
String? commandAgentId({Object? configuredAgent, String? agentTypeName}) {
  final configured = configuredAgent is String ? configuredAgent.trim().toLowerCase() : '';
  if (configured.isNotEmpty) return configured;

  final name = _normalize(agentTypeName ?? '');
  if (name.isEmpty) return null;
  final withoutCli = name.replaceFirst(RegExp(r'cli$'), '');
  final known = _idByName[name] ?? _idByName[withoutCli];
  if (known != null) return known;

  for (final id in const ['opencode', 'codex', 'claude']) {
    if (name.contains(id)) return id;
  }
  return withoutCli.isEmpty ? name : withoutCli;
}
