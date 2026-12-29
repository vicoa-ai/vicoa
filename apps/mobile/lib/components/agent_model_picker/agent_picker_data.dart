import 'package:flutter/material.dart';

import '/backend/agent_catalog.dart';
import '/backend/agent_modes.dart';
import '/backend/chat_run.dart' show RunPick;
import '/l10n/app_localizations.dart';

export '/backend/chat_run.dart' show RunPick;

/// What the agent picker shows. Null [onPick]: it can only be looked at.
class AgentPickerData {
  const AgentPickerData({required this.current, required this.agents, this.onPick, this.saved, this.mode, this.note});

  /// Need not be one of [agents].
  final PickerAgent current;
  final List<PickerAgent> agents;
  final ValueChanged<RunPick>? onPick;
  final SavedAgentChoice? saved;
  final ModeChoice? mode;
  final String? note;
}

/// The user's saved agents (`/api/v1/agents` rows). One that is picked runs on
/// what it was saved with, so there is no model to choose beside it.
class SavedAgentChoice {
  const SavedAgentChoice({required this.profiles, required this.selected, required this.onPick, this.teamNames = const {}, this.blockedReason});
  final List<dynamic> profiles;
  final Map<dynamic, dynamic>? selected;

  /// Null leaves the saved agent.
  final ValueChanged<Map<dynamic, dynamic>?> onPick;
  final Map<String, String> teamNames;

  /// Why an agent can't be picked here, else null.
  final String? Function(Map<dynamic, dynamic> profile)? blockedReason;
}

class ModeChoice {
  const ModeChoice({required this.label, required this.modes, required this.selected, this.onPick});
  final String label;
  final List<CatalogEnumEntry> modes;
  final String? selected;
  final ValueChanged<String>? onPick;
}

String notInstalledNote(AppLocalizations l10n, String agentLabel) => '${l10n.agentConfigNotInstalledPrefix(agentLabel)}vicoa daemon${l10n.agentConfigNotInstalledSuffix}';

/// The mode a new session of [agent] starts in, as [run] has it.
ModeChoice startModeChoice(AppLocalizations l10n, CatalogAgent? agent, SessionConfig run, void Function({String? permissionMode, String? opencodeMode}) onPick) {
  final hasOwnModes = agent?.modes.isNotEmpty ?? false;
  return ModeChoice(
    label: hasOwnModes ? l10n.agentConfigMode : l10n.agentConfigPermission,
    modes: startModes(agent, run.model),
    selected: hasOwnModes ? run.opencodeMode : run.permissionMode,
    onPick: (mode) => hasOwnModes ? onPick(opencodeMode: mode) : onPick(permissionMode: mode),
  );
}

String profileIdOf(Map<dynamic, dynamic> profile) => profile['id']?.toString() ?? '';

String profileNameOf(Map<dynamic, dynamic> profile) => profile['name']?.toString() ?? '';

/// The user's own agents, then each team's by the team's name.
List<({String label, List<Map<dynamic, dynamic>> profiles})> groupSavedAgents(List<dynamic> profiles, Map<String, String> teamNames, {required String ownLabel, required String teamLabel}) {
  final own = <Map<dynamic, dynamic>>[];
  final byTeam = <String, List<Map<dynamic, dynamic>>>{};
  for (final profile in profiles.whereType<Map>()) {
    final team = profile['team_id']?.toString() ?? '';
    (team.isEmpty ? own : byTeam.putIfAbsent(team, () => [])).add(profile);
  }
  final teams = [for (final MapEntry(:key, :value) in byTeam.entries) (label: teamNames[key] ?? teamLabel, profiles: value)]..sort((a, b) => a.label.compareTo(b.label));
  return [if (own.isNotEmpty) (label: ownLabel, profiles: own), ...teams];
}

IconData modeIcon(String mode) => switch (mode) {
      'default' || 'ask' => Icons.shield_outlined,
      'readOnly' => Icons.visibility_outlined,
      'auto' => Icons.bolt_rounded,
      'acceptEdits' => Icons.edit_outlined,
      'bypassPermissions' => Icons.local_fire_department_outlined,
      'build' => Icons.handyman_outlined,
      _ => isPlanModeId(mode) ? Icons.edit_note_rounded : Icons.tune_rounded,
    };
