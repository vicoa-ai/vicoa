import 'dart:async';
import 'dart:convert';

import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';

import '/app_state.dart';
import '/backend/agent_catalog.dart';
import '/backend/chat_run.dart';
import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/command_agent.dart';
import '/custom_code/utils/control_messages.dart';
import '/custom_code/utils/machine_agents.dart';
import '/custom_code/utils/machine_utils.dart' as machines;
import '/custom_code/utils/open_question.dart';
import '/custom_code/utils/run_with.dart';
import '/custom_code/utils/session_liveness.dart' show SessionLiveness;
import '/custom_code/utils/session_messages.dart' show sessionMessageOf;
import '/flutter_flow/app_locale.dart';
import '/flutter_flow/custom_functions.dart' show extractPermissionModeFromContent, hasInitialBypassPermissionMode, hasRemoteSessionStartMessage;
import '/pages/new_session/last_used_configs.dart';
import 'components/message_queue_status.dart' show kSendStatusFailed, sendStatus;

final AgentCatalog _baseCatalog = agentCatalogFallback();

String? _text(Object? value) => value is String && value.isNotEmpty ? value : null;

/// The agent, model, effort and mode of a chat: what its session runs with,
/// what is picked for the next message, and changing either.
mixin ChatRunMixin {
  String? get instanceId;
  dynamic get instanceData;
  List<dynamic> get messages;
  VoidCallback? get runOnStateChanged;
  bool get isSessionOwner;
  bool get resumesOnSend;
  bool canSendMessages();
  int get messageMetadataRevision;
  List<CachedAgentEntry> get liveModelEntries;
  List<Map<String, String>> get acpAvailableModes;
  Future<void> loadSlashCommands();

  /// Bumped on every change to what [chatRun] is made of, the messages aside.
  int runRevision = 0;

  ({int run, int metadata, int messages, ChatRun value})? _chatRun;

  /// A change the agent never got.
  VoidCallback? onRunChangeFailed;

  RunSettings _picked = const RunSettings();

  /// The agent [_picked] was picked beside: a model or an effort means nothing
  /// to the next one.
  String? _pickedFor;

  /// What a control message asked for, until the session reports it.
  RunSettings _asked = const RunSettings();
  Timer? _askedTimer;
  static const Duration _askedTimeout = Duration(seconds: 15);

  dynamic _machine;
  actions.MachineAgentModelsCache? _machineLists;
  Map<String, SessionConfig> _lastUsed = const {};
  AgentCatalog _catalog = _baseCatalog;
  String? _choicesFor;

  void _runChanged() {
    runRevision++;
    runOnStateChanged?.call();
  }

  void disposeChatRun() => _askedTimer?.cancel();

  Map<dynamic, dynamic> get _config {
    final config = instanceData is Map ? instanceData['session_config'] : null;
    return config is Map ? config : const {};
  }

  String? get _agentTypeName => instanceData is Map ? _text(instanceData['agent_type_name']) ?? _text(instanceData['agent_type']) : null;

  String? get runningAgentId => commandAgentId(configuredAgent: _config['agent'], agentTypeName: _agentTypeName);

  bool get _startedInApp {
    final metadata = instanceData is Map ? instanceData['instance_metadata'] : null;
    return metadata is Map && metadata['source'] == 'app';
  }

  bool get _takesRunWith => takesRunWith(instanceData);

  /// The last mode the chat itself names, for a session that doesn't report one.
  String? _modeSaidInChat(String agentId) {
    final own = sinceAgentSwitch(messages, agentId);
    for (final message in own.reversed.whereType<Map>()) {
      // What another session sent is text for the agent whatever it quotes.
      if (sessionMessageOf(message) != null) continue;
      final content = messageTextOf(message);
      final mode = agentId == 'opencode' ? _opencodeModeIn(content) : extractPermissionModeFromContent(content);
      if (mode != null) return mode;
    }
    return null;
  }

  static String? _opencodeModeIn(String content) {
    for (final token in controlTokensIn(content)) {
      if (token['setting'] == 'agent_type') return _text(token['value']);
    }
    return null;
  }

  /// What the session says it runs with.
  @visibleForTesting
  RunSettings get reportedSettings {
    final config = _config;
    final agentId = runningAgentId;
    final permission = _text(config['permission_mode']);
    final current = _text(config['current_mode']);
    final mode = switch (agentId) {
      'opencode' => _text(config['opencode_mode']),
      'claude' || 'codex' => permission ?? current,
      _ => current ?? permission,
    };
    final fallbackMode = switch (agentId) { 'opencode' => 'build', 'claude' || 'codex' => 'default', _ => null };
    return RunSettings(
      agent: agentId,
      model: _text(config['current_model']) ?? _text(config['model']),
      effort: _text(config['thinking_effort']) ?? _text(config['reasoning_effort']),
      mode: mode ?? (agentId == null ? null : _modeSaidInChat(agentId)) ?? fallbackMode,
    );
  }

  /// The running agent, with the models and modes its session reported.
  CatalogAgent? _runningAgent(RunSettings reported) {
    final agentId = reported.agent;
    if (agentId == null) return null;
    final agent = sessionGearAgent(_catalog, agentId, liveModelEntries, runningModelId: reported.model, machineModels: _machineLists?.models[agentId]);
    final modes = acpAvailableModes;
    if (agent == null || modes.isEmpty || agentId == 'claude' || agentId == 'opencode') return agent;
    return agent.copyWith(permissionModes: [for (final mode in modes) CatalogEnumEntry(id: mode['id']!, label: mode['label']!)]);
  }

  ChatRun chatRun() {
    final known = _chatRun;
    if (known != null && known.run == runRevision && known.metadata == messageMetadataRevision && known.messages == messages.length) return known.value;
    final run = _readChatRun();
    _chatRun = (run: runRevision, metadata: messageMetadataRevision, messages: messages.length, value: run);
    return run;
  }

  ChatRun _readChatRun() {
    final reported = reportedSettings;
    final agent = _runningAgent(reported);
    final ownModel = agent?.models?.firstWhereOrNull((model) => model.isDefault) ?? agent?.models?.firstOrNull;
    final ownMode = agent?.permissionModes.firstWhereOrNull((mode) => mode.isDefault);
    final isBuiltIn = reported.agent == 'claude' || reported.agent == 'codex' || reported.agent == 'opencode';
    final settings = (isBuiltIn ? reported : RunSettings(model: ownModel?.id, mode: ownMode?.id).withChanges(reported)).withChanges(_asked);
    final sent = settingsOnTheirWay(messages.where((message) => sendStatus(message) != kSendStatusFailed));
    final picksForNow = _picked.agent != null || _pickedFor == (sent.agent ?? reported.agent);
    return ChatRun(
      reported: settings,
      sent: sent,
      picked: picksForNow ? _picked : const RunSettings(),
      takesRunWith: _takesRunWith,
      runningAgent: agent,
      runningLabel: agent?.label ?? _agentTypeName ?? customAgentLabel(reported.agent ?? ''),
      catalog: _catalog,
      canSkipPermissions: reported.agent != 'claude' || _startedInApp || hasInitialBypassPermissionMode(messages) || hasRemoteSessionStartMessage(messages),
      listsSettled: _machineLists?.isEmpty == false,
      offered: _takesRunWith && isSessionOwner && _machine != null ? machineAgents(_baseCatalog, _catalog, _machine) : null,
      left: agentsBefore(messages),
      lastUsed: _lastUsed,
      defaultEffortLabel: tr().agentConfigEffortDefault,
    );
  }

  /// A pick can wait for the message that resumes the session, if its agent
  /// reads it from there.
  bool get canPickRun => isSessionOwner && canSendMessages() && (_takesRunWith || !resumesOnSend);

  bool canPickMode(ChatRun run) => switch (run.modeTarget) {
        ModeTarget.runningAgent => isSessionOwner && canSendMessages() && !resumesOnSend,
        ModeTarget.nextAgent => canPickRun,
        ModeTarget.none => false,
      };

  /// The machine's agents and their models, and what each was last used with.
  /// Until they are here only the running agent is offered.
  Future<void> loadRunChoices() async {
    final id = instanceData is Map ? _text(instanceData['machine_id']) : null;
    if (id == null || !isSessionOwner || _choicesFor == id) return;
    final model = reportedSettings.model;
    final isUnlisted = model != null && !liveModelEntries.any((entry) => entry.id == model);
    if (!_takesRunWith && !isUnlisted) return;
    _choicesFor = id;
    final known = SessionLiveness.instance.machineFor(id);
    final saysWhatItHas = known != null && (known['metadata'] ?? known['machine_metadata']) is Map;
    final machine = saysWhatItHas ? known : (await actions.apiGetMachinesOrNull())?.firstWhereOrNull((machine) => machines.machineId(machine) == id);
    if (machine == null) {
      _choicesFor = null;
      return;
    }
    _lastUsed = await readLastUsedConfigs();
    _setChoices(machine, null);
    _setChoices(machine, await actions.apiGetMachineAgentModels(id));
  }

  void _setChoices(dynamic machine, actions.MachineAgentModelsCache? lists) {
    _machine = machine;
    _machineLists = lists;
    _catalog = machineCatalog(_baseCatalog, machine, lists ?? const actions.MachineAgentModelsCache());
    _runChanged();
  }

  void restorePickedSettings() {
    final id = instanceId;
    final stored = id == null ? null : FFAppState().getChatPickedSettings(id);
    _picked = RunSettings.fromJson(stored);
    _pickedFor = stored is Map ? _text(stored['beside']) : null;
  }

  void _pick(RunSettings picked, String? beside) {
    final commandsFor = chatRun().next.agent;
    _picked = picked;
    _pickedFor = beside;
    final id = instanceId;
    if (id != null) FFAppState().setChatPickedSettings(id, picked.isEmpty ? null : {...picked.toJson(), if (beside != null) 'beside': beside});
    _runChanged();
    if (chatRun().next.agent != commandsFor) unawaited(loadSlashCommands());
  }

  void pickRun(RunPick pick) {
    final run = chatRun();
    if (_takesRunWith) {
      _pick(run.pickedAfter(pick), run.afterSent.agent);
      return;
    }
    final RunSettings(:model, :effort) = run.running;
    final toModel = pick.model;
    final toEffort = pick.effort ?? '';
    if (toModel != null && toModel != model) unawaited(_ask(RunSettings(model: toModel), 'Change model to $toModel.', setting: 'model', value: toModel, from: model));
    if (toEffort.isNotEmpty && toEffort != effort) unawaited(_ask(RunSettings(effort: toEffort), 'Change effort to $toEffort.', setting: 'effort', value: toEffort, from: effort));
  }

  void pickMode(String mode) {
    final run = chatRun();
    switch (run.modeTarget) {
      case ModeTarget.nextAgent:
        _pick(run.pickedAfterMode(mode), run.afterSent.agent);
      case ModeTarget.runningAgent when mode != run.running.mode:
        final label = run.modes.firstWhereOrNull((entry) => entry.id == mode)?.label ?? mode;
        final isOpencode = run.running.agent == 'opencode';
        unawaited(_ask(
          RunSettings(mode: mode),
          isOpencode ? 'Switch agent to $mode.' : 'Change the permission mode to $label.',
          setting: isOpencode ? 'agent_type' : 'permission_mode',
          value: mode,
          from: run.running.mode,
        ));
      case ModeTarget.runningAgent || ModeTarget.none:
        break;
    }
  }

  void pickPlanMode() {
    final plan = chatRun().modes.firstWhereOrNull((mode) => isPlanModeId(mode.id));
    if (plan != null) pickMode(plan.id);
  }

  /// Sends the control message that changes one setting at once.
  Future<void> _ask(RunSettings change, String sentence, {required String setting, required String value, required String? from}) async {
    final id = instanceId;
    if (id == null) return;
    _asked = _asked.withChanges(change);
    _askedTimer?.cancel();
    _askedTimer = Timer(_askedTimeout, _forgetAsked);
    _runChanged();
    final sent = await actions.apiChatWithAgent(id, '$sentence ${jsonEncode({'type': 'control', 'setting': setting, 'value': value, if (from != null) 'from': from})}');
    if (sent != null) return;
    _forgetAsked();
    onRunChangeFailed?.call();
  }

  void _forgetAsked() {
    _askedTimer?.cancel();
    if (_asked.isEmpty) return;
    _asked = const RunSettings();
    _runChanged();
  }

  /// Runs [update], which changes [instanceData], and lets go of what was asked
  /// for once the session reports a new value.
  void whileInstanceChanges(VoidCallback update) {
    final before = reportedSettings;
    final configBefore = _config;
    final nameBefore = _agentTypeName;
    update();
    final after = reportedSettings;
    if (nameBefore != _agentTypeName || !const DeepCollectionEquality().equals(configBefore, _config)) runRevision++;
    if (after != before) {
      _asked = before.agent != after.agent
          ? const RunSettings()
          : RunSettings(
              model: before.model == after.model ? _asked.model : null,
              effort: before.effort == after.effort ? _asked.effort : null,
              mode: before.mode == after.mode ? _asked.mode : null,
            );
    }
  }

  /// What the next message has to ask for. An answer to a question starts no
  /// turn, so a change of agent waits for the message after it.
  RunWith? runWithForNextMessage() {
    final run = chatRun();
    return run.switchesAgent && hasOpenQuestion(messages) ? null : run.runWith;
  }

  /// Lets go of what is picked once a message that asks for it is sent.
  void forgetPicked(RunWith sent) {
    if (_picked.isEmpty) return;
    final asks = RunSettings.fromJson(sent.asks.toJson());
    final picked = RunSettings.fromJson({..._picked.toJson(), 'model': modelToAskFor(_picked.agent, _picked.model)});
    if (asks.withChanges(picked) == asks) _pick(const RunSettings(), null);
  }

  /// A queued message goes back into the composer, and what it asked for with it.
  void takeBackSettings(String messageId) {
    final message = messages.whereType<Map>().firstWhereOrNull((message) => messageIdOf(message) == messageId);
    final asked = message == null ? null : runWithOf(message);
    if (asked != null) _pick(pickedAfterRetrieve(asked, _picked), chatRun().afterSent.agent);
  }
}
