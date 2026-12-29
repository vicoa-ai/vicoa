import 'package:flutter/material.dart';

import '/components/agent_model_picker/agent_model_picker.dart';
import '/components/agent_model_picker/agent_picker_data.dart';
import '/constants/welcome_demo_session.dart' show isWelcomeDemoInstance;
import '/l10n/app_localizations.dart';
import '/pages/agent_chat/agent_chat_model.dart';

/// Whether the chat knows enough about its agent to show what it runs with.
bool hasAgentToShow(AgentChatModel model) {
  final run = model.chatRun();
  return !isWelcomeDemoInstance(model.instanceId) && (run.runningAgent != null || run.agents.length > 1);
}

AgentPickerData? chatPickerData(AppLocalizations l10n, AgentChatModel model) {
  final run = model.chatRun();
  final current = run.current;
  if (current == null) return null;
  final canPick = model.canPickRun;
  return AgentPickerData(
    current: current,
    agents: run.agents,
    onPick: canPick ? model.pickRun : null,
    mode: ModeChoice(
      label: run.next.agent == 'opencode' ? l10n.agentConfigMode : l10n.agentConfigPermission,
      modes: run.modes,
      selected: run.next.mode,
      onPick: model.canPickMode(run) ? model.pickMode : null,
    ),
    note: canPick ? null : (model.isSessionOwner ? l10n.chatInputSessionReadOnly : l10n.agentPickerOwnerOnly),
  );
}

Future<void> showChatAgentPicker(BuildContext context, AgentChatModel model, Listenable changes) {
  final l10n = AppLocalizations.of(context);
  FocusManager.instance.primaryFocus?.unfocus();
  return showAgentModelPicker(context, read: () => chatPickerData(l10n, model), changes: changes);
}
