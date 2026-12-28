/// What a running chat's picker shows and offers, and what the next message
/// runs with. The rules of the web's `components/chat-view/chat-view.tsx`.
library;

import '/custom_code/utils/machine_agents.dart';
import '/custom_code/utils/run_with.dart';
import 'agent_catalog.dart';
import 'agent_modes.dart';
import 'agent_switch.dart';

/// A choice in the picker. A null field was not picked.
typedef RunPick = ({String agentId, String? model, String? effort});

/// Who a mode picked now is for.
enum ModeTarget {
  /// The agent running now, at once.
  runningAgent,

  /// The agent picked for the next message, along with it.
  nextAgent,

  /// Nobody yet: the message that brings the next agent in is on its way.
  none,
}

class ChatRun {
  /// [reported] is what the session says it runs with, [sent] what the
  /// messages on their way ask for ([settingsOnTheirWay]), and [picked] what
  /// waits in the composer. Null [offered]: the agent can't be changed here.
  ChatRun({
    required RunSettings reported,
    required this.sent,
    required RunSettings picked,
    required this.takesRunWith,
    required this.runningAgent,
    required this.runningLabel,
    required this.catalog,
    this.canSkipPermissions = true,
    this.listsSettled = true,
    this.offered,
    this.left = const {},
    this.lastUsed = const {},
    this.defaultEffortLabel = 'Default',
  }) : _picked = takesRunWith ? picked : const RunSettings() {
    final sentToRunning = takesRunWith && arrivingAgentFor(reported, sent) == null;
    running = sentToRunning ? reported.withChanges(RunSettings(model: sent.model, effort: sent.effort)) : reported;
    afterSent = settingsAfter(running, sent);
    picksOtherAgent = _picked.agent != null && _picked.agent != afterSent.agent;
    next = picksOtherAgent ? _picked : pickForRunningAgent(afterSent, _picked, agentOf(afterSent.agent));
  }

  final RunSettings sent;
  final RunSettings _picked;
  final bool takesRunWith;
  final CatalogAgent? runningAgent;
  final String runningLabel;
  final AgentCatalog catalog;

  /// A Claude Code session in a terminal only gets there if it started there.
  final bool canSkipPermissions;
  final bool listsSettled;
  final MachineAgents? offered;
  final Map<String, LeftAgent> left;
  final Map<String, SessionConfig> lastUsed;
  final String defaultEffortLabel;

  late final RunSettings running;

  /// What runs once the messages on their way have been taken.
  late final RunSettings afterSent;
  late final bool picksOtherAgent;
  late final RunSettings next;

  static String? arrivingAgentFor(RunSettings reported, RunSettings sent) => sent.agent != null && sent.agent != reported.agent ? sent.agent : null;

  /// The agent a message on its way brings in.
  String? get arrivingAgent => arrivingAgentFor(running, sent);

  /// What the message written now has to ask for.
  RunWith? get runWith => takesRunWith ? runWithFor(next, running: running, sent: sent) : null;

  bool get staysWithAgent => next.agent == running.agent;

  bool get switchesAgent => next.agent != afterSent.agent;

  /// What is known of an agent that runs here, ran here or could.
  CatalogAgent? agentOf(String? id) => id == running.agent ? runningAgent : (id == null ? null : catalog.agentById(id));

  String _labelOf(String id) {
    if (id == running.agent) return runningLabel;
    for (final entry in [...?offered?.installed, ...?offered?.missing]) {
      if (entry.id == id) return entry.label;
    }
    return catalog.agentById(id)?.label ?? customAgentLabel(id);
  }

  PickerAgent _runOf(String id, RunSettings settings) {
    final agent = agentOf(id);
    if (agent == null) return PickerAgent(id: id, label: _labelOf(id));
    return pickerAgent(agent, model: settings.model, effort: settings.effort, label: _labelOf(id), offerDefaultEffort: id != running.agent, defaultEffortLabel: defaultEffortLabel);
  }

  RunSettings _settingsOf(String id) => settingsForAgent(id, catalog: catalog, listsSettled: listsSettled, left: left[id], lastUsed: lastUsed[id], switchingFrom: afterSent);

  /// Null while it is unknown which agent runs.
  late final PickerAgent? current = switch (next.agent) { final id? => _runOf(id, next), null => null };

  /// The agents to pick from, the current one included.
  late final List<PickerAgent> agents = () {
    final shown = current;
    if (shown == null) return const <PickerAgent>[];
    final staying = afterSent.agent;
    final ids = [for (final entry in offered?.installed ?? const <AgentEntry>[]) entry.id];
    if (staying != null && !ids.contains(staying)) ids.insert(0, staying);
    if (!ids.contains(shown.id)) ids.insert(0, shown.id);
    return [for (final id in ids) if (id == shown.id) shown else _runOf(id, id == staying ? afterSent : _settingsOf(id))];
  }();

  /// What is picked after [pick], for the next message.
  RunSettings pickedAfter(RunPick pick) {
    final change = RunSettings(model: pick.model, effort: pick.effort);
    if (pick.agentId != afterSent.agent) {
      return pickForOtherAgent(pick.agentId == next.agent ? next : _settingsOf(pick.agentId), change, agentOf(pick.agentId));
    }
    final picked = (picksOtherAgent ? const RunSettings() : _picked).withChanges(change);
    return RunSettings(model: picked.model == afterSent.model ? null : picked.model, effort: picked.effort == afterSent.effort ? null : picked.effort);
  }

  RunSettings pickedAfterMode(String mode) => next.withChanges(RunSettings(mode: mode));

  late final List<CatalogEnumEntry> modes = staysWithAgent
      ? [for (final mode in startModes(runningAgent, next.model)) if (canSkipPermissions || mode.id != 'bypassPermissions' || running.mode == mode.id) mode]
      : takeoverModes(agentOf(next.agent), next.model);

  ModeTarget get modeTarget => staysWithAgent ? ModeTarget.runningAgent : (picksOtherAgent ? ModeTarget.nextAgent : ModeTarget.none);
}
