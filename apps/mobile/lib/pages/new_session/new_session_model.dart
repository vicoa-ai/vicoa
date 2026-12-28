import '/backend/agent_catalog.dart';
import '/constants/slash_commands.dart' show AppCommand;
import '/flutter_flow/flutter_flow_util.dart';
import '/flutter_flow/custom_functions.dart' as functions;
import '/custom_code/actions/index.dart' as actions;
import '/custom_code/actions/rpc_git.dart';
import '/custom_code/actions/ws_client.dart' show RpcException;
import '/custom_code/utils/composer_references.dart';
import '/custom_code/widgets/reference_chip_controller.dart';
import '/custom_code/utils/file_mention_utils.dart';
import '/custom_code/utils/chat_annotations.dart';
import '/custom_code/utils/fork_transcript.dart';
import '/custom_code/utils/machine_utils.dart';
import '/custom_code/utils/project_paths.dart';
import '/custom_code/utils/slash_command_utils.dart';
import '/custom_code/utils/worktree_selection.dart';
import '/pages/agent_chat/components/pending_attachment.dart';
import '/pages/agent_chat/components/voice_dictation_bar.dart';
import '/pages/agent_chat/voice_transcription_provider.dart';
import 'new_session_widget.dart' show NewSessionWidget;
import 'package:audio_waveforms/audio_waveforms.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'dart:async';
import 'dart:convert';

class NewSessionModel extends FlutterFlowModel<NewSessionWidget>
    with FileMentionMixin, SlashCommandMixin, ComposerReferenceMixin, ChatAnnotationsMixin {
  NewSessionModel({this.forkContext, this.annotationHandoff, this.seedTaskId, String? seedProjectId, this.seedMachineId})
      : _pendingProjectId = seedProjectId {
    annotations = annotationHandoff?.annotations ?? const [];
  }

  /// The task this session was started from (Tasks → Start session). Its title
  /// and description already top the prompt and the session is linked to it,
  /// so it wins over any `#`-referenced task.
  final String? seedTaskId;

  /// The conversation a fork carried in from an earlier session: prepended to
  /// the first message at submit, shown as a removable chip until then, and
  /// the source of the machine / folder / agent this screen opens on. Null for
  /// an ordinary new session. Deliberately NOT persisted — unlike the draft
  /// prompt, a history that outlived the screen would quietly attach itself to
  /// an unrelated session later.
  ForkSessionContext? forkContext;

  /// Text selected in another session ("Continue in new session"): the
  /// composer's annotations start from it, and for the session's owner it names
  /// the machine / folder / agent this screen opens on. Kept after the pill is
  /// removed, the way a removed fork leaves the screen where it is. Like the
  /// fork, deliberately NOT persisted.
  final ChatAnnotationHandoff? annotationHandoff;

  /// Whether the fork's agent won over the remembered one, so the async
  /// preference restore below does not undo it.
  bool _forkAgentApplied = false;

  /// The project Home's empty project row opened this screen on, until its
  /// folder is applied (see [applySeedProject]).
  String? _pendingProjectId;

  /// The machine that row was under, in the Machines view.
  final String? seedMachineId;

  /// Ask where [project] lives on [machine] ("Set project location"): the
  /// screen opens the sheet and hands its answer to [replaceProject] and
  /// [useFolder]. Set by the widget.
  void Function(Map<String, dynamic> project, dynamic machine)? onRequestProjectLocation;

  /// Whether [_loadMachines] has restored the machine and folder, which the
  /// seed project then overrides (the 30s refresh can fill [machines] first).
  @visibleForTesting
  bool machinesRestored = false;

  List<dynamic> machines = [];
  bool isLoadingMachines = true;
  /// Nothing to show yet: the first machine list is on its way and none is
  /// cached, so it isn't known whether a computer is connected at all.
  bool get awaitingFirstMachine => isLoadingMachines && machines.isEmpty && FFAppState().cachedMachines.isEmpty;
  String? selectedMachineId;
  // Machines a live spawn/resume RPC just failed against (no_handler /
  // disconnected). The heartbeat-driven "online" badge (machine_utils, 90s
  // window) can lag a dead WebSocket link, so a spawn can fail against a
  // machine the picker still shows online. A failed RPC is ground truth the
  // link is down: mark it offline locally so the picker greys it and Submit
  // disables, breaking the tap-retry-tap loop. Auto-expires (a link that
  // recovers isn't hidden forever) and is cleared early when the user re-picks
  // the machine.
  final Map<String, DateTime> _rpcOfflineMarks = {};
  static const Duration _rpcOfflineWindow = Duration(seconds: 45);
  Timer? _refreshTimer;
  Timer? _directoryDebounceTimer;
  String? _selectedAgentType;
  String? get selectedAgentType => _selectedAgentType;
  set selectedAgentType(String? value) {
    _selectedAgentType = value;
    if (value != null) {
      FFAppState().updateUserPreferences((p) => p..newSessionAgentType = value);
    }
  }
  // The folder to work in: a project's root or a subfolder of it — never a
  // worktree path (a typed worktree path is normalised back to its repo with
  // the worktree selected, see [_probeDirectoryIsGitRepo]). Persisted; the
  // spawn cwd is derived from this + the checkout at submit and never stored.
  TextEditingController directoryController = TextEditingController();
  FocusNode directoryFocusNode = FocusNode();
  // The user's projects (all machines), from GET /api/v1/projects: the picker
  // sheet lists the ones linked to a folder on the selected machine and the
  // folder card names the one the directory falls under.
  List<dynamic> projects = const [];
  // Worktree selection (only meaningful when the selected machine advertises
  // worktree support and the directory is a git repo). `none` keeps today's
  // spawn-in-directory behavior.
  WorktreeMode worktreeMode = WorktreeMode.none;
  String? selectedWorktreePath;
  String? selectedWorktreeBranch;
  // Whether the selected directory is a git repo, probed per directory. `null`
  // means unknown (offline machine or a failed probe) and keeps the worktree
  // card visible; only a definitive `not_a_repo` hides it. The previous answer
  // is held while a probe is in flight so the card doesn't blink when moving
  // between two non-repo folders.
  bool? directoryIsGitRepo;
  // The repo behind the directory as the daemon sees it (main checkout +
  // linked worktrees), from the same probe. Null until probed and for a plain
  // folder / old daemon. Drives the worktree-path normalisation, the restore
  // check (a remembered worktree git no longer lists is dropped) and the
  // subfolder carried into a worktree at spawn.
  WorktreeListing? repoListing;
  int _gitRepoProbeToken = 0;
  ReferenceChipController promptController = ReferenceChipController();
  FocusNode promptFocusNode = FocusNode();
  bool isSubmitting = false;
  VoidCallback? onStateChanged;

  // Files picked for the first message. Upload is deferred to submit time —
  // /api/v1/attachments needs an agent_instance_id, and no instance exists
  // until the session spawns (see _submit in the widget).
  final List<PendingAttachment> pendingAttachments = [];
  late VoiceTranscriptionProvider voiceTranscriptionProvider;
  String? speechErrorMessage;
  bool shouldOpenSpeechSettings = false;
  VoiceDictationUiState? voiceDictationUiState;
  String voiceCommittedTranscript = '';
  String voicePartialTranscript = '';
  String _voiceOriginalDraft = '';
  Duration voiceElapsedDuration = Duration.zero;
  Timer? _voiceElapsedTimer;

  // SSE polling state for spawn request
  StreamSubscription<Map<String, dynamic>>? _instanceStreamSubscription;

  // Draft persistence key for the new-session prompt. Reuses the chat-draft
  // store keyed by instanceId; the leading underscores guarantee no collision
  // with real UUIDs.
  static const String _draftPromptKey = '__new_session__';

  void saveDraftPrompt() {
    FFAppState().setChatDraft(_draftPromptKey, promptController.markdown);
  }

  void restoreDraftPrompt() {
    final draftText = FFAppState().getChatDraft(_draftPromptKey);
    if (draftText.isNotEmpty) {
      promptController.setMarkdown(draftText);
      filterFileMentions(promptController.text);
      syncReferenceDetails();
    }
  }

  /// The first message the new session receives: the forked conversation (when
  /// one is attached) above whatever the user typed, with any annotations under
  /// it. Both spawn paths go through here — the prompt bundled into the spawn
  /// command, and the deferred send used when attachments are waiting on an
  /// instance id.
  String composeFirstMessage() {
    final typed = composeOutgoingMessage(appendAnnotations(promptController.markdown.trim(), annotations), firstMessageReferences());
    final history = forkContext?.text.trim() ?? '';
    if (history.isEmpty) return typed;
    return typed.isEmpty ? history : '$history\n\n$typed';
  }

  /// The `#` references the first message carries: the prompt's links, minus
  /// one to the seeding task (already on top).
  List<ComposerReference> firstMessageReferences() => [
        for (final ref in liveReferences(promptController.markdown))
          if (!(ref.kind == 'task' && ref.id == seedTaskId)) ref,
      ];

  /// The task the new session is filed under: the seeding task (started
  /// from the task), or none. A `#`-referenced task is only noted
  /// ([referencedTaskIdsForStart]); naming a task is not starting work on it.
  String? get linkTaskId {
    final seed = seedTaskId;
    return seed != null && seed.isNotEmpty ? seed : null;
  }

  /// The tasks the first message `#`-references, to note the new session in
  /// their activity once it exists. A `#` to the seeding task is left out
  /// with its block, since that task is already on top.
  List<String> get referencedTaskIdsForStart => referencedTaskIds(firstMessageReferences());

  /// Drop the forked conversation: the session starts from a clean slate.
  void removeForkContext() {
    forkContext = null;
    onStateChanged?.call();
  }

  void clearDraftPrompt() {
    promptController.clear();
    FFAppState().clearChatDraft(_draftPromptKey);
    clearPendingReferences();
  }

  /// Agents offered by the new-session UI — the catalog, so a new built-in
  /// agent ships via a catalog bump instead of a hardcoded list, plus any the
  /// selected machine reports that this build has never heard of.
  ///
  /// Those extras are user-defined providers from that machine's
  /// ~/.vicoa/config.json. The catalog compiled into this app cannot list them,
  /// and making the user wait for an App Store release before a provider they
  /// added by editing a file becomes selectable would defeat the point.
  List<Map<String, dynamic>> get agentTypes {
    final catalogAgents = agentCatalog?.agents ?? const <CatalogAgent>[];
    final known = {for (final a in catalogAgents) a.id};
    final custom = (selectedMachineAvailableAgents ?? const <String, bool>{})
        .keys
        .where((id) => !known.contains(id))
        .toList()
      ..sort();
    return [
      for (final a in catalogAgents)
        {'id': a.id, 'name': a.label, 'isComingSoon': false},
      for (final id in custom)
        {'id': id, 'name': customAgentLabel(id), 'isComingSoon': false},
    ];
  }

  // Per-agent catalog + selection state (plan §7.3). Loaded SWR-style on
  // sheet open; the baked-in fallback keeps the sheet renderable offline.
  static const String _persistenceKey = 'vicoa:last-remote-session-selection-v2';
  static const String _legacyPersistenceKey = 'vicoa:last-remote-session-selection';
  // Agents a daemon lists without a session (`refresh-agent-models`); the rest
  // (the ACP agents) need [_maybeProbeAgent] to show their own lists.
  static const Set<String> _listedWithoutASession = {'claude', 'codex', 'pi', 'omp', 'antigravity', 'opencode'};
  AgentCatalog? agentCatalog;
  bool isLoadingCatalog = false;
  /// Selected machine's per-agent model (and mode) lists, keyed by agent id,
  /// from GET /machines/{id}/agent-models: what each agent CLI there offers,
  /// with each model's efforts. Empty until loaded, or when the machine has
  /// reported nothing yet (then the picker falls back to the catalog).
  actions.MachineAgentModelsCache _machineAgentModels =
      const actions.MachineAgentModelsCache();
  /// Which machine's lists [_machineAgentModels] holds (null while the
  /// selected machine's are loading), and the machine whose agent CLIs are
  /// being re-read. Until both settle, a remembered model the lists don't
  /// name is kept rather than swapped for the default.
  String? _agentModelsMachineId;
  String? _agentModelsRefreshingFor;
  /// Machines asked to re-read their agent CLIs, and `machine:agent` pairs
  /// probed, during this visit: once each.
  final Set<String> _refreshedMachines = {};
  final Set<String> _probedAgents = {};
  bool _disposed = false;

  /// Catalog the new-session picker should render: the base catalog with the
  /// selected machine's lists merged in (falls back to base), plus a
  /// synthesized entry for every listed agent the static catalog cannot
  /// describe, labelled with the daemon's own `agent_labels`.
  AgentCatalog? get pickerCatalog {
    final base = agentCatalog;
    if (base == null) return null;
    if (_machineAgentModels.isEmpty) return base;
    return catalogWithCachedModels(
      base,
      _machineAgentModels.models,
      cachedModes: _machineAgentModels.modes,
      agentLabels: parseAgentLabels(getSelectedMachine()),
    );
  }

  /// Whether the selected machine's lists have loaded and it isn't re-reading
  /// its agent CLIs: only then does the picker swap a remembered model the
  /// lists don't name for the default.
  bool get agentModelsSettled =>
      selectedMachineId != null && _agentModelsMachineId == selectedMachineId && _agentModelsRefreshingFor != selectedMachineId;

  /// [pickerCatalog] and [agentModelsSettled], for a picker sheet open while
  /// they change (a machine's lists landing).
  final ValueNotifier<PickerLists?> pickerLists = ValueNotifier(null);

  void _publishPickerLists() {
    if (_disposed) return;
    final catalog = pickerCatalog;
    pickerLists.value = catalog == null ? null : PickerLists(catalog, settled: agentModelsSettled);
  }

  /// What the user picked per agent, as stored: never reconciled against a
  /// list, so a model the selected machine's lists don't have (still loading,
  /// or only on another machine) is remembered all the same. What the card
  /// shows and a spawn sends is [sessionConfig], worked out from it.
  final Map<String, SessionConfig> _perAgentConfigs = {};

  Map<String, SessionConfig> get storedConfigs => Map.unmodifiable(_perAgentConfigs);

  SessionConfig storedConfigFor(String agentId) => _perAgentConfigs[agentId] ?? SessionConfig(agent: agentId);

  /// The selected agent's config as the card shows it and a spawn sends it:
  /// the stored one reconciled against [pickerCatalog], with anything the
  /// lists rule out replaced by its default. Null for an agent nothing can
  /// describe yet (a provider only the machine knows, before its list lands).
  SessionConfig? get sessionConfig {
    final agent = _selectedAgentType;
    if (agent == null) return null;
    final stored = _perAgentConfigs[agent];
    final catalog = pickerCatalog;
    if (catalog == null) return stored;
    if (stored == null && catalog.agentById(agent) == null) return null;
    return (stored ?? SessionConfig(agent: agent)).reconcileAgainst(catalog, keepUnlistedModel: !agentModelsSettled);
  }

  // FileMentionMixin requirements
  @override
  TextEditingController get fileMentionTextController => promptController;
  @override
  VoidCallback? get fileMentionOnStateChanged => onStateChanged;

  // ComposerReferenceMixin requirements
  @override
  ReferenceChipController get referenceTextController => promptController;
  @override
  VoidCallback? get referenceOnStateChanged => onStateChanged;
  @override
  bool get referencesYieldToMentions => showFileMentionSuggestions;

  @override
  VoidCallback? get annotationsOnStateChanged => onStateChanged;

  // SlashCommandMixin requirements
  @override
  TextEditingController get slashCommandTextController => promptController;
  @override
  VoidCallback? get slashCommandOnStateChanged => onStateChanged;
  @override
  String? resolveSlashCommandAgentId() => _selectedAgentType;
  @override
  String? resolveSlashCommandMachineId() => selectedMachineId;
  @override
  String? resolveSlashCommandProjectPath() => functions.toAbsolutePath(_launch.directory, _selectedMachineHomeDir);

  @override
  void initState(BuildContext context) {
    debugLogWidgetClass(this);

    // Bootstrap config state from the baked-in fallback FIRST — agentTypes
    // (and therefore isAgentTypeSelectable) derive from the catalog now, so
    // the saved-agent restore below needs it in place.
    agentCatalog = agentCatalogFallback();
    _publishPickerLists();

    // Restore last-used agent type, falling back to first selectable
    final appState = FFAppState();
    // A fork continues a specific run, so the source session's agent wins over
    // whatever this screen was last left on. Same for a carried-over selection.
    final forkAgent = forkContext?.agentType ?? annotationHandoff?.agentType;
    final savedAgent = appState.userPreferences.newSessionAgentType;
    if (forkAgent != null && isAgentTypeSelectable(forkAgent)) {
      selectedAgentType = forkAgent;
      _forkAgentApplied = true;
    } else if (savedAgent != null && isAgentTypeSelectable(savedAgent)) {
      selectedAgentType = savedAgent;
    } else {
      final available = agentTypes;
      final defaultAgent = available.firstWhere(
        (a) => !(a['isComingSoon'] as bool? ?? false),
        orElse: () => available.isNotEmpty ? available.first : {'id': 'claude'},
      );
      selectedAgentType = defaultAgent['id'] as String?;
    }

    // Restore last-used machine (validated after machines load). A fork lands
    // on the machine the source session ran on — its folder only exists there.
    selectedMachineId =
        forkContext?.machineId ?? annotationHandoff?.machineId ?? appState.userPreferences.newSessionMachineId;
    voiceTranscriptionProvider = DeepgramVoiceTranscriptionProvider();

    _loadMachines();
    _refreshTimer = Timer.periodic(Duration(seconds: 30), (_) => _refreshMachines());

    _restorePersistedSelection().then((_) => loadAgentCatalog());
    unawaited(loadSlashCommands());
    unawaited(loadProjects());
  }

  /// Fetch the user's projects for the folder picker + folder card. Best
  /// effort: on failure the card falls back to the folder's own name and the
  /// picker to the typed path.
  Future<void> loadProjects() async {
    final list = await actions.apiGetProjects();
    projects = list ?? [];
    applySeedProject();
    onStateChanged?.call();
  }

  /// Start in the seed project once both the machines and the projects have
  /// loaded, over whatever was restored: on [seedMachineId], even offline, when
  /// the project has a folder there; else on an online machine that has it, the
  /// selected one first ([pickProjectMachine]), switching to it. Set up on no
  /// online machine: ask where it lives on one. Only on offline machines: its
  /// folder there, so the offline notice says why nothing can start.
  @visibleForTesting
  void applySeedProject() {
    final projectId = _pendingProjectId;
    if (projectId == null || !machinesRestored || machines.isEmpty || projects.isEmpty) return;
    _pendingProjectId = null;
    final project = projects.firstWhere(
      (p) => p is Map && p['id']?.toString() == projectId,
      orElse: () => null,
    );
    if (project is! Map) return;
    final seedMachine = seedMachineId;
    final seedPath = projectFolderOn(project, seedMachine);
    if (seedMachine != null && seedPath != null && machineById(seedMachine) != null) {
      useFolder(seedMachine, seedPath);
      return;
    }
    final choice = pickProjectMachine(project, machineAvailability, [selectedMachineId]);
    if (choice != null) _startProjectOn(Map<String, dynamic>.from(project), choice);
  }

  /// Start in [project] where [pickProjectMachine] chose: its folder on that
  /// machine, switching to it, or — set up on no online machine — the "Set
  /// project location" sheet for that one, with the folder cleared meanwhile
  /// so nothing starts in another project's.
  void _startProjectOn(Map<String, dynamic> project, ProjectMachineChoice choice) {
    final path = choice.path;
    if (choice.kind != ProjectMachineChoiceKind.setUp && path != null) {
      useFolder(choice.machineId, path);
      return;
    }
    useFolder(choice.machineId, '');
    final machine = machineById(choice.machineId);
    if (machine != null) onRequestProjectLocation?.call(project, machine);
  }

  /// The machines as [pickProjectMachine] reads them, online first (the order
  /// [machines] is kept in).
  List<MachineAvailability> get machineAvailability => [
        for (final m in machines)
          if (machineId(m) case final String id) (machineId: id, online: isMachineOnline(m)),
      ];

  dynamic machineById(String id) => machines.firstWhere((m) => machineId(m) == id, orElse: () => null);

  /// Work in [directory] on [machineId], switching to that machine when it
  /// isn't the selected one.
  void useFolder(String machineId, String directory) {
    if (machineId != selectedMachineId) {
      selectMachine(machineId, directory: directory);
    } else {
      directoryController.text = directory;
      onDirectoryChanged();
    }
    onStateChanged?.call();
  }

  /// Swap in [project] as the server now has it (a folder just linked), so the
  /// picker and the folder card see the new link at once.
  void replaceProject(Map<String, dynamic> project) {
    final id = project['id']?.toString();
    if (id == null) return;
    final next = [...projects];
    final index = next.indexWhere((p) => p is Map && p['id']?.toString() == id);
    if (index < 0) {
      next.add(project);
    } else {
      next[index] = project;
    }
    projects = next;
    onStateChanged?.call();
  }

  String? get _selectedMachineHomeDir => getMachineHomeDir(getSelectedMachine());

  /// The picker sheet's list: projects linked to a folder on the selected
  /// machine, newest activity first.
  List<ProjectPickerEntry> get pickerProjects => projectsOnMachine(projects, selectedMachineId);

  /// The rest of the user's projects, under "Project not set up" in the
  /// picker: picking one asks where it lives on this machine first.
  List<Map<String, dynamic>> get unlinkedProjects => projectsNotOnMachine(projects, selectedMachineId);

  /// The project the current folder falls under on the selected machine, or
  /// null for a folder no project claims yet.
  ProjectDirectoryMatch? get directoryProject => resolveProjectForDirectory(
      directoryController.text, selectedMachineId, projects, _selectedMachineHomeDir);

  /// What the folder card shows: the project's name (`vicoa · apps/web` for a
  /// subfolder), or the folder's own name when no project claims it.
  String get directoryLabel => directoryChipLabel(directoryController.text, directoryProject);

  Future<void> _restorePersistedSelection() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      String? rawV2 = prefs.getString(_persistenceKey);
      if (rawV2 == null) {
        // Silent v1 → v2 migration (plan §3.5). v1 only stored {machineId, agent}.
        final rawV1 = prefs.getString(_legacyPersistenceKey);
        if (rawV1 != null) {
          try {
            final v1 = json.decode(rawV1) as Map<String, dynamic>;
            final migrated = <String, dynamic>{
              'lastMachineId': v1['machineId'],
              'lastAgent': v1['agent'],
              'perAgent': const <String, dynamic>{},
            };
            await prefs.setString(_persistenceKey, json.encode(migrated));
            await prefs.remove(_legacyPersistenceKey);
            rawV2 = json.encode(migrated);
          } catch (_) {
            // Garbage in v1 → ignore and let caller start fresh.
          }
        }
      }
      if (rawV2 == null) return;
      final decoded = json.decode(rawV2) as Map<String, dynamic>;
      final lastAgent = decoded['lastAgent'] as String?;
      if (lastAgent != null && !_forkAgentApplied && isAgentTypeSelectable(lastAgent)) {
        selectedAgentType = lastAgent;
      }
      // As stored: reconciling here, against the baked-in catalog, would drop
      // every model only a machine's list names (and the next save would make
      // that permanent). [sessionConfig] works out what to show from it.
      final perAgent = decoded['perAgent'] as Map<String, dynamic>?;
      if (perAgent != null) {
        perAgent.forEach((agentId, raw) {
          if (raw is Map) {
            _perAgentConfigs[agentId] = SessionConfig.fromJson({...Map<String, dynamic>.from(raw), 'agent': agentId});
          }
        });
      }
      onStateChanged?.call();
      unawaited(loadSlashCommands());
    } catch (e) {
      debugPrint('NewSession: failed to restore persisted selection: $e');
    }
  }

  Future<void> _persistSelection() async {
    final catalog = agentCatalog;
    final perAgentJson = <String, dynamic>{};
    _perAgentConfigs.forEach((agentId, cfg) {
      perAgentJson[agentId] = cfg.toJson();
    });
    final payload = <String, dynamic>{
      'lastMachineId': selectedMachineId,
      'lastAgent': _selectedAgentType,
      'perAgent': perAgentJson,
    };
    if (catalog != null) payload['catalogVersion'] = catalog.version;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_persistenceKey, json.encode(payload));
    } catch (e) {
      debugPrint('NewSession: persist failed: $e');
    }
  }

  /// SWR-style refresh: keep current state visible, fetch in background
  /// (plan §3.11). The stored configs stay as they are; [sessionConfig]
  /// reconciles against whatever catalog is current.
  Future<void> loadAgentCatalog() async {
    if (isLoadingCatalog) return;
    isLoadingCatalog = true;
    try {
      final fresh = await actions.apiGetAgentCatalog();
      if (_disposed) return;
      agentCatalog = fresh;
      _publishPickerLists();
      onStateChanged?.call();
    } finally {
      isLoadingCatalog = false;
    }
  }

  @override
  Set<AppCommand> resolveAppCommands() {
    final agent = _pickerAgent;
    if (agent == null) return const {};
    final models = agent.models ?? const [];
    return {
      if (models.isNotEmpty) AppCommand.model,
      if (agent.thinkingEfforts.isNotEmpty || agent.reasoningEfforts.isNotEmpty || models.any((m) => m.effort != null || (m.efforts?.isNotEmpty ?? false)))
        AppCommand.effort,
      if (agent.permissionModes.isNotEmpty || agent.modes.isNotEmpty) AppCommand.permissions,
      if (_planModeIn(agent.permissionModes) != null || _planModeIn(agent.modes) != null) AppCommand.plan,
    };
  }

  CatalogAgent? get _pickerAgent => pickerCatalog?.agentById(_selectedAgentType ?? '');

  String? _planModeIn(List<CatalogEnumEntry> modes) {
    for (final mode in modes) {
      if (isPlanModeId(mode.id)) return mode.id;
    }
    return null;
  }

  void switchToPlanMode() {
    final agent = _pickerAgent;
    if (agent == null) return;
    setSessionConfig(storedConfigFor(agent.id).merged(
      permissionMode: _planModeIn(agent.permissionModes),
      opencodeMode: _planModeIn(agent.modes),
    ));
  }

  /// Replace the active agent's stored config and persist. The active agent
  /// is derived from [config.agent] so changing agents inside the sheet flows
  /// naturally through this single setter. [config] is what the user picked
  /// (the sheet returns its edits over the stored config), never a resolved
  /// fallback: see [_perAgentConfigs].
  void setSessionConfig(SessionConfig config) {
    _selectedAgentType = config.agent;
    _perAgentConfigs[config.agent] = config;
    if (isAgentTypeSelectable(config.agent)) {
      FFAppState().updateUserPreferences((p) => p..newSessionAgentType = config.agent);
    }
    _persistSelection();
    onStateChanged?.call();
    unawaited(loadSlashCommands());
    ensureAgentModels(config.agent);
  }

  String get sessionConfigSummaryText {
    final cfg = sessionConfig;
    final catalog = pickerCatalog;
    if (cfg == null || catalog == null) {
      final agent = agentTypes.firstWhere((a) => a['id'] == _selectedAgentType, orElse: () => {});
      return (agent['name'] as String?) ?? 'Agent';
    }
    return sessionConfigSummary(catalog, cfg);
  }

  bool get isVoiceDictationVisible => voiceDictationUiState != null;
  bool get isSpeechInitializing => voiceDictationUiState == VoiceDictationUiState.starting;
  bool get isListening => voiceDictationUiState == VoiceDictationUiState.listening;
  bool get isVoiceProcessing => voiceDictationUiState == VoiceDictationUiState.processing;
  bool get canConfirmVoiceInput => isListening;
  String get voiceDisplayTranscript {
    final partial = voicePartialTranscript.trim();
    if (partial.isNotEmpty) {
      final committed = voiceCommittedTranscript.trim();
      return committed.isEmpty ? partial : '$committed $partial';
    }
    return voiceCommittedTranscript.trim();
  }

  RecorderController? get voiceRecorderController => voiceTranscriptionProvider.recorderController;

  Future<void> startDictation() async {
    if (isVoiceDictationVisible) {
      return;
    }
    speechErrorMessage = null;
    shouldOpenSpeechSettings = false;
    _voiceOriginalDraft = promptController.text.trimRight();
    voiceCommittedTranscript = '';
    voicePartialTranscript = '';
    voiceElapsedDuration = Duration.zero;
    voiceDictationUiState = VoiceDictationUiState.starting;
    _startVoiceElapsedTimer();
    onStateChanged?.call();
    final started = await _startVoiceRecognitionSession();
    if (!started) {
      _voiceElapsedTimer?.cancel();
      voiceDictationUiState = null;
      if (speechErrorMessage == null) {
        speechErrorMessage = 'Speech recognition is unavailable right now.';
      }
      onStateChanged?.call();
    }
  }

  Future<void> stopDictation({bool cancel = false, bool commitToInput = false}) async {
    if (!isVoiceDictationVisible && !voiceTranscriptionProvider.isListening) {
      return;
    }
    if (cancel) {
      voiceDictationUiState = null;
      onStateChanged?.call();
      await voiceTranscriptionProvider.cancel();
      _resetVoiceDictationState();
    } else {
      voiceDictationUiState = VoiceDictationUiState.processing;
      onStateChanged?.call();
      await voiceTranscriptionProvider.stop();
      final hasSpeechError = speechErrorMessage?.isNotEmpty == true;
      if (commitToInput && !hasSpeechError && voiceDisplayTranscript.trim().isNotEmpty) {
        _commitVoiceTranscriptToInput();
      }
      _resetVoiceDictationState();
    }
  }

  Future<bool> _startVoiceRecognitionSession() async {
    final started = await voiceTranscriptionProvider.start(
      onResult: _handleSpeechResult,
      onStatus: _handleSpeechStatus,
      onError: _handleSpeechError,
    );
    if (started) {
      voiceDictationUiState = VoiceDictationUiState.listening;
      speechErrorMessage = null;
      shouldOpenSpeechSettings = false;
      onStateChanged?.call();
    }
    return started;
  }

  void _handleSpeechStatus(VoiceTranscriptionStatus status) {
    if (status == VoiceTranscriptionStatus.listening) {
      voiceDictationUiState = VoiceDictationUiState.listening;
      onStateChanged?.call();
    }
  }

  void _handleSpeechResult(VoiceTranscriptionResult result) {
    if (result.clearInterim) {
      voicePartialTranscript = '';
      onStateChanged?.call();
      return;
    }
    final recognized = result.text.trim();
    if (recognized.isEmpty) {
      return;
    }
    if (result.isFinal) {
      voiceCommittedTranscript = _appendTranscriptSegment(voiceCommittedTranscript, recognized);
      voicePartialTranscript = '';
    } else {
      voicePartialTranscript = recognized;
    }
    onStateChanged?.call();
  }

  void _handleSpeechError(VoiceTranscriptionError error) {
    speechErrorMessage = error.message;
    shouldOpenSpeechSettings = error.shouldOpenSettings;
    _voiceElapsedTimer?.cancel();
    voiceDictationUiState = null;
    onStateChanged?.call();
  }

  String _appendTranscriptSegment(String existing, String segment) {
    final current = existing.trim();
    final next = segment.trim();
    if (next.isEmpty) {
      return current;
    }
    if (current.isEmpty) {
      return next;
    }
    if (current.toLowerCase().endsWith(next.toLowerCase())) {
      return current;
    }
    return '$current $next'.replaceAll(RegExp(r'\s+'), ' ').trim();
  }

  void _commitVoiceTranscriptToInput() {
    final dictated = voiceDisplayTranscript.trim();
    final combined = _voiceOriginalDraft.isEmpty
        ? dictated
        : dictated.isEmpty
            ? _voiceOriginalDraft
            : '$_voiceOriginalDraft $dictated';
    promptController
      ..text = combined.trim()
      ..selection = TextSelection.fromPosition(TextPosition(offset: combined.trim().length));
    filterFileMentions(promptController.text);
    filterReferences(promptController.text);
  }

  void _resetVoiceDictationState() {
    _voiceElapsedTimer?.cancel();
    _voiceElapsedTimer = null;
    voiceDictationUiState = null;
    voiceCommittedTranscript = '';
    voicePartialTranscript = '';
    voiceElapsedDuration = Duration.zero;
    onStateChanged?.call();
  }

  void _startVoiceElapsedTimer() {
    _voiceElapsedTimer?.cancel();
    _voiceElapsedTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      voiceElapsedDuration += const Duration(seconds: 1);
      onStateChanged?.call();
    });
  }

  Future<void> refreshSpeechAvailability() async {
    if (isVoiceDictationVisible) {
      return;
    }
    speechErrorMessage = null;
  }

  Future<void> _refreshMachines() async {
    try {
      final freshMachines = await actions.apiGetMachines();
      machines = _sortMachinesByStatus(freshMachines);
      // The machine may have come online (or updated its daemon) since.
      _maybeRefreshAgentModels();
      _publishPickerLists();
      onStateChanged?.call();
    } catch (e) {
      debugPrint('Error refreshing machines: $e');
    }
  }

  /// Online first, then most-recently-seen first (machine-management D16) —
  /// shared with the machines list page.
  List<dynamic> _sortMachinesByStatus(List<dynamic> source) =>
      sortMachinesByStatus(source);

  Future<void> _loadMachines() async {
    try {
      final freshMachines = await actions.apiGetMachines();
      machines = _sortMachinesByStatus(freshMachines);
      // Validate restored machine ID; fall back to default if not found
      if (selectedMachineId != null) {
        final exists = machines.any((m) => (m['machine_id'] ?? m['id']) == selectedMachineId);
        if (!exists) selectedMachineId = null;
      }
      if (selectedMachineId == null && machines.isNotEmpty) {
        _selectDefaultMachine();
      } else if (selectedMachineId != null) {
        // Restore directory + worktree for the saved machine
        final machine = machines.firstWhere(
          (m) => (m['machine_id'] ?? m['id']) == selectedMachineId,
          orElse: () => null,
        );
        if (machine != null) _restoreDirectoryAndWorktreeForMachine(machine);
      }
      _ensureAgentSupportedByMachine();
      isLoadingMachines = false;
      onStateChanged?.call();
      _reloadDirectoryDerivedState();
      unawaited(_loadMachineAgentModels(selectedMachineId));
      _maybeRefreshAgentModels();
      machinesRestored = true;
      applySeedProject();
    } catch (e) {
      debugPrint('Error loading machines: $e');
      machines = [];
      isLoadingMachines = false;
      onStateChanged?.call();
    }
  }

  void _selectDefaultMachine() {
    if (machines.isEmpty) return;
    // Prefer the first online machine; fall back to the first machine overall.
    final defaultMachine = machines.firstWhere(
      (m) => isMachineOnline(m),
      orElse: () => machines.first,
    );
    selectedMachineId = defaultMachine['machine_id'] ?? defaultMachine['id'];
    FFAppState().updateUserPreferences((p) => p..newSessionMachineId = selectedMachineId);
    _updateDirectoryForMachine(defaultMachine);
    // Sync the persisted directory/worktree to this machine's default so a stale
    // directory from a previous (now gone) machine isn't restored next time.
    _persistDirectory();
    persistWorktreeSelection();
  }

  /// Switch to [machineId] from the machine picker, keeping the project the
  /// folder belongs to: its folder on the new machine, with the same
  /// subfolder, or, not set up there yet, the "Set project location" sheet,
  /// which switches once it is saved (cancelling stays here). With no project,
  /// or to an offline machine it isn't on, the machine's own default folder.
  /// Picking the machine already selected keeps the folder.
  void switchMachine(String machineId) {
    if (machineId == selectedMachineId) {
      _rpcOfflineMarks.remove(machineId);
      onStateChanged?.call();
      return;
    }
    final match = directoryProject;
    if (match != null) {
      final root = projectFolderOn(match.project, machineId);
      if (root != null) {
        selectMachine(machineId, directory: joinSubpath(root, match.subpath));
        onStateChanged?.call();
        return;
      }
      final machine = machineById(machineId);
      if (machine != null && isMachineOnline(machine) && canLinkMyFolder(match.project)) {
        onRequestProjectLocation?.call(match.project, machine);
        return;
      }
    }
    selectMachine(machineId);
    onStateChanged?.call();
  }

  /// Make [machineId] the selected machine, working in [directory] there, or
  /// its default folder when null.
  void selectMachine(String machineId, {String? directory}) {
    selectedMachineId = machineId;
    // Re-picking a machine is a fresh intent to use it — drop any stale local
    // offline mark so a recovered link isn't blocked by the leftover override.
    _rpcOfflineMarks.remove(machineId);
    FFAppState().updateUserPreferences((p) => p..newSessionMachineId = machineId);
    // A worktree path is repo- and machine-specific; clear it so it can't carry
    // over to a different machine.
    resetWorktreeSelection();
    final machine = machines.firstWhere(
      (m) => (m['machine_id'] ?? m['id']) == machineId,
      orElse: () => null,
    );
    if (directory != null) {
      directoryController.text = directory;
    } else if (machine != null) {
      _updateDirectoryForMachine(machine);
    }
    // The new machine gets its directory and a cleared worktree; sync both
    // into persistence so they're what gets restored next visit.
    _persistDirectory();
    persistWorktreeSelection();
    _ensureAgentSupportedByMachine();
    _reloadDirectoryDerivedState();
    // Clear the previous machine's lists immediately, then refetch so the
    // picker never shows another machine's models while in flight.
    _machineAgentModels = const actions.MachineAgentModelsCache();
    _agentModelsMachineId = null;
    _publishPickerLists();
    unawaited(_loadMachineAgentModels(machineId));
    _maybeRefreshAgentModels();
  }

  /// Fetch the selected machine's per-agent model lists for the picker.
  /// Best-effort: on error or no lists the picker just uses catalog defaults,
  /// and the lists count as loaded either way.
  Future<void> _loadMachineAgentModels(String? machineId) async {
    if (machineId == null) return;
    final cache = await actions.apiGetMachineAgentModels(machineId);
    // Drop a stale response if the user switched machines mid-flight.
    if (_disposed || selectedMachineId != machineId) return;
    _machineAgentModels = cache;
    _agentModelsMachineId = machineId;
    _publishPickerLists();
    onStateChanged?.call();
    ensureAgentModels(_selectedAgentType);
  }

  /// Ask the selected machine to re-read its agent CLIs, once per machine per
  /// visit: an agent updated since the daemon started may offer models (or
  /// efforts) its stored list doesn't have. Nearly free when nothing changed
  /// (the daemon compares each CLI's fingerprint); when something did, the
  /// fresh list is already stored by the time the call returns, so one
  /// refetch shows it. An old daemon can't, and keeps its stored lists.
  void _maybeRefreshAgentModels() {
    final machineId = selectedMachineId;
    if (_disposed || machineId == null || _refreshedMachines.contains(machineId)) return;
    final machine = getSelectedMachine();
    if (machine == null || !isMachineOnline(machine) || !machineSupportsAgentModelsRefresh(machine)) return;
    _refreshedMachines.add(machineId);
    _agentModelsRefreshingFor = machineId;
    _publishPickerLists();
    unawaited(_refreshAgentModels(machineId));
  }

  Future<void> _refreshAgentModels(String machineId) async {
    try {
      final agents = await actions.rpcRefreshAgentModels(call: actions.VicoaWsClient.instance.callRpc, machineId: machineId);
      if (_disposed || selectedMachineId != machineId) return;
      if (!agents.values.any((a) => a.hasFreshList)) return;
      final cache = await actions.apiGetMachineAgentModels(machineId);
      if (_disposed || selectedMachineId != machineId) return;
      _machineAgentModels = cache;
      _agentModelsMachineId = machineId;
    } on RpcException catch (e) {
      // The link dropped or the daemon timed out: the stored lists stand.
      debugPrint('NewSession: refresh-agent-models on $machineId: $e');
    } on actions.AgentModelsRpcException catch (e) {
      debugPrint('NewSession: refresh-agent-models on $machineId: $e');
    } finally {
      if (_agentModelsRefreshingFor == machineId) _agentModelsRefreshingFor = null;
      _publishPickerLists();
      if (!_disposed) onStateChanged?.call();
    }
  }

  /// Make sure [agentId]'s own models (and efforts) are known on the selected
  /// machine. An ACP agent's are known only once one of its sessions ran
  /// there, or something filled the machine's lists in (a Check or Add on the
  /// desktop's Providers page). When the agent has no list yet, the machine
  /// is online and its daemon routes `provider-probe`, run one probe in the
  /// background and refetch the lists: once per (machine, agent) per visit,
  /// never blocking the form. A failed probe leaves the picker as it is (the
  /// Providers page is where the reason shows). Not for the agents
  /// `refresh-agent-models` lists, which list without a session.
  void ensureAgentModels(String? agentId) {
    final machineId = selectedMachineId;
    if (_disposed || machineId == null || agentId == null || _listedWithoutASession.contains(agentId)) return;
    if (_agentModelsMachineId != machineId) return;
    if ((_machineAgentModels.models[agentId]?.isNotEmpty ?? false)) return;
    final machine = getSelectedMachine();
    if (machine == null || !isMachineOnline(machine) || !machineSupportsProviderConfig(machine)) return;
    if (!_probedAgents.add('$machineId:$agentId')) return;
    unawaited(_probeAgent(machineId, agentId));
  }

  Future<void> _probeAgent(String machineId, String agentId) async {
    try {
      final ok = await actions.rpcProbeProvider(call: actions.VicoaWsClient.instance.callRpc, machineId: machineId, providerId: agentId);
      if (!ok || _disposed || selectedMachineId != machineId) return;
      final cache = await actions.apiGetMachineAgentModels(machineId);
      if (_disposed || selectedMachineId != machineId) return;
      _machineAgentModels = cache;
      _agentModelsMachineId = machineId;
      _publishPickerLists();
      onStateChanged?.call();
    } on RpcException catch (e) {
      // A cold start can outlast the RPC timeout; the picker keeps the
      // catalog's placeholders.
      debugPrint('NewSession: provider-probe $agentId on $machineId: $e');
    } on actions.AgentModelsRpcException catch (e) {
      debugPrint('NewSession: provider-probe $agentId on $machineId: $e');
    }
  }

  /// Refresh everything derived from the selected machine + directory.
  void _reloadDirectoryDerivedState() {
    _directoryDebounceTimer?.cancel();
    _directoryDebounceTimer = Timer(const Duration(milliseconds: 500), () {
      loadFileMentions();
      unawaited(loadSlashCommands());
      unawaited(_probeDirectoryIsGitRepo());
    });
  }

  /// Ask the daemon whether the selected directory is a git repo. Uses
  /// `git-worktree-list` — the cheapest repo check the daemon exposes, and the
  /// same call the picker sheet makes when it opens. Only a definitive
  /// `not_a_repo` sets false; a transport failure resets to unknown so the card
  /// fails open rather than staying hidden on a real repo.
  ///
  /// The listing itself is kept ([repoListing]) and drives two corrections:
  /// a folder that is one of the repo's linked worktrees is normalised back
  /// to the repo's main checkout (at the same subfolder) with that worktree
  /// selected — the folder card is the project, the worktree card the
  /// checkout — and a remembered worktree git no longer lists is dropped.
  Future<void> _probeDirectoryIsGitRepo() async {
    final machineId = selectedMachineId;
    final cwd = directoryController.text.trim();
    final token = ++_gitRepoProbeToken;
    if (machineId == null || cwd.isEmpty || !isMachineOnline(getSelectedMachine())) {
      directoryIsGitRepo = null;
      repoListing = null;
      onStateChanged?.call();
      return;
    }
    bool? isRepo;
    WorktreeListing? listing;
    try {
      listing = await rpcGitWorktreeListing(call: actions.VicoaWsClient.instance.callRpc, machineId: machineId, cwd: cwd);
      isRepo = true;
    } on GitOpsException catch (e) {
      if (e.code == 'not_a_repo') isRepo = false;
    } catch (e) {
      debugPrint('NewSession: git-repo probe failed: $e');
    }
    // Drop a stale response if the directory/machine changed mid-flight.
    if (token != _gitRepoProbeToken) return;
    directoryIsGitRepo = isRepo;
    repoListing = listing;
    if (listing != null && _normaliseWorktreeDirectory(cwd, listing)) return;
    _dropVanishedWorktreeSelection(listing);
    onStateChanged?.call();
  }

  /// When [cwd] sits inside one of the repo's linked worktrees, move the
  /// folder onto the repo's main checkout (same subfolder) and select that
  /// worktree. Returns true when it did — the directory change re-runs the
  /// probe against the main checkout.
  bool _normaliseWorktreeDirectory(String cwd, WorktreeListing listing) {
    final main = listing.mainPath;
    if (main == null) return false;
    final homeDir = _selectedMachineHomeDir;
    if (relativeSubpath(cwd, main, homeDir) != null) return false; // inside the repo: fine
    for (final wt in listing.worktrees) {
      final subpath = relativeSubpath(cwd, wt.path, homeDir);
      if (subpath == null) continue;
      directoryController.text = joinSubpath(listing.mainDisplayPath ?? main, subpath);
      worktreeMode = WorktreeMode.existing;
      selectedWorktreePath = wt.path;
      selectedWorktreeBranch = wt.currentBranch;
      _persistDirectory();
      persistWorktreeSelection();
      _reloadDirectoryDerivedState();
      onStateChanged?.call();
      return true;
    }
    return false;
  }

  /// A remembered worktree that git no longer lists (removed since the last
  /// visit) is dropped silently rather than left as a dangling selection.
  void _dropVanishedWorktreeSelection(WorktreeListing? listing) {
    if (listing == null || worktreeMode != WorktreeMode.existing) return;
    final selected = selectedWorktreePath;
    if (selected == null) return;
    final homeDir = _selectedMachineHomeDir;
    final stillThere = listing.worktrees.any((w) => !w.prunable && canonicalPath(w.path, homeDir) == canonicalPath(selected, homeDir));
    if (stillThere) return;
    resetWorktreeSelection();
    persistWorktreeSelection();
  }

  void onDirectoryChanged() {
    // The worktree list is per-directory; a new directory invalidates any
    // prior worktree selection.
    resetWorktreeSelection();
    _persistDirectory();
    persistWorktreeSelection();
    _reloadDirectoryDerivedState();
  }

  /// Where a machine starts when nothing is remembered for it: its most
  /// recently used project's folder (the backend files the repo root here,
  /// never a worktree or subfolder), else its home. Only the *default* reads
  /// this — the picker sheet lists projects, not this list.
  void _updateDirectoryForMachine(dynamic machine) {
    final recentDirs = recentDirectoriesOf(machine);
    if (recentDirs.isNotEmpty) {
      directoryController.text = recentDirs.first;
    } else {
      final homeDir = getMachineHomeDir(machine);
      directoryController.text = homeDir ?? '~/';
    }
  }

  // Delegate to the shared machine_utils helpers so this screen and the
  // machines list page agree on the online window (90s, machine-management D5)
  // and the display-name fallbacks — single source of truth, no duplication.
  bool isMachineOnline(dynamic machine) {
    final id = machine is Map
        ? (machine['machine_id'] ?? machine['id'])?.toString()
        : null;
    // A recent RPC failure overrides the heartbeat badge (see _rpcOfflineMarks).
    if (id != null && _isLocallyOffline(id)) return false;
    return isMachineOnlineFromMap(machine);
  }

  /// Record that a spawn/resume RPC just failed against [machineId] because its
  /// live link is down, so the picker treats it as offline until the mark ages
  /// out. Called from the New Session screen on a connectivity RPC error.
  void markMachineRpcOffline(String machineId) {
    _rpcOfflineMarks[machineId] = DateTime.now();
    onStateChanged?.call();
  }

  bool _isLocallyOffline(String machineId) {
    final at = _rpcOfflineMarks[machineId];
    if (at == null) return false;
    if (DateTime.now().difference(at) >= _rpcOfflineWindow) {
      _rpcOfflineMarks.remove(machineId);
      return false;
    }
    return true;
  }

  String getMachineDisplayName(dynamic machine) => machineDisplayName(machine);

  dynamic getSelectedMachine() {
    if (selectedMachineId == null) return null;
    return machines.firstWhere(
      (m) => (m['machine_id'] ?? m['id']) == selectedMachineId,
      orElse: () => null,
    );
  }

  bool isAgentTypeSelectable(String? agentId) {
    if (agentId == null) return false;
    final agent = agentTypes.firstWhere((a) => a['id'] == agentId, orElse: () => {});
    if (agent.isEmpty || (agent['isComingSoon'] as bool? ?? false)) return false;
    return isAgentSupportedByMachine(agentId);
  }

  /// available_agents map from the selected machine's daemon metadata.
  /// Null when the machine (or an old daemon) doesn't report availability.
  Map<String, bool>? get selectedMachineAvailableAgents =>
      parseAvailableAgents(getSelectedMachine());

  /// Whether the selected machine's daemon supports git worktrees. Drives
  /// whether the new-session worktree card is shown at all (§5.3). False for
  /// old daemons that don't advertise the capability.
  bool get selectedMachineSupportsWorktree =>
      machineSupportsWorktree(getSelectedMachine());

  /// Reset the worktree selection — used when the machine or directory changes
  /// so a stale worktree path never leaks into a spawn on a different repo.
  void resetWorktreeSelection() {
    worktreeMode = WorktreeMode.none;
    selectedWorktreePath = null;
    selectedWorktreeBranch = null;
  }

  /// Persist the working directory for the selected machine so returning to this
  /// screen restores it (see [_restoreDirectoryAndWorktreeForMachine]).
  void _persistDirectory() {
    FFAppState().updateUserPreferences((p) => p..newSessionDirectory = directoryController.text.trim());
  }

  /// Persist the current worktree selection for the selected machine+directory.
  /// A `none` selection stores null so it reads back as "no restore".
  void persistWorktreeSelection() {
    final wt = worktreeMode == WorktreeMode.none
        ? null
        : <String, dynamic>{'mode': worktreeMode.name, 'path': selectedWorktreePath, 'branch': selectedWorktreeBranch};
    FFAppState().updateUserPreferences((p) => p..newSessionWorktree = wt);
  }

  /// Restore the directory + worktree persisted for the saved machine. Both are
  /// always written together, so the stored worktree matches the stored
  /// directory; a missing directory falls back to the machine default with no
  /// worktree restored.
  void _restoreDirectoryAndWorktreeForMachine(dynamic machine) {
    // A fork opens on the source session's folder. Any worktree is left to the
    // git probe that follows: it normalises a worktree path back to its repo
    // and re-selects the worktree, which is also what a typed path does.
    final forkDir = (forkContext?.directory ?? annotationHandoff?.directory)?.trim();
    if (forkDir != null && forkDir.isNotEmpty) {
      directoryController.text = forkDir;
      resetWorktreeSelection();
      return;
    }
    final savedDir = FFAppState().userPreferences.newSessionDirectory;
    if (savedDir == null || savedDir.isEmpty || isLaunchFolder(savedDir)) {
      _updateDirectoryForMachine(machine);
      resetWorktreeSelection();
      return;
    }
    directoryController.text = savedDir;
    final wt = FFAppState().userPreferences.newSessionWorktree;
    final modeName = wt == null ? null : wt['mode'] as String?;
    final mode = WorktreeMode.values.firstWhere((m) => m.name == modeName, orElse: () => WorktreeMode.none);
    if (mode == WorktreeMode.none) {
      resetWorktreeSelection();
      return;
    }
    worktreeMode = mode;
    selectedWorktreePath = wt!['path'] as String?;
    selectedWorktreeBranch = wt['branch'] as String?;
  }

  /// Whether the selected machine's daemon can spawn [agentId]. A machine
  /// with no availability metadata is treated as supporting everything
  /// (old daemons predate the field); a machine WITH metadata that lacks
  /// the key cannot spawn that agent (its daemon predates the agent).
  bool isAgentSupportedByMachine(String agentId) {
    final available = selectedMachineAvailableAgents;
    if (available == null) return true;
    return available[agentId] == true;
  }

  /// When the selected machine doesn't support the current agent, fall back
  /// to the first supported one so the picker never points at an agent the
  /// daemon would reject.
  void _ensureAgentSupportedByMachine() {
    final current = _selectedAgentType;
    if (current != null && isAgentSupportedByMachine(current)) return;
    final fallback = agentTypes.firstWhere(
      (a) => isAgentSupportedByMachine(a['id'] as String),
      orElse: () => {},
    );
    if (fallback.isNotEmpty) selectedAgentType = fallback['id'] as String;
  }

  Future<void> loadFileMentions() async {
    if (selectedMachineId == null || isLoadingFileMentions) return;

    final directory = directoryController.text.trim();
    if (directory.isEmpty) {
      fileMentions = [];
      return;
    }

    isLoadingFileMentions = true;

    try {
      final machine = getSelectedMachine();
      final homeDir = getMachineHomeDir(machine);
      final absolutePath = functions.toAbsolutePath(directory, homeDir);

      if (absolutePath == null || absolutePath.isEmpty) {
        fileMentions = [];
        return;
      }

      debugPrint('Loading file mentions for new session: $absolutePath');
      final files = await actions.apiGetFileMentions(absolutePath);
      fileMentions = files;
      debugPrint('Loaded ${fileMentions.length} file mentions');
    } catch (e) {
      debugPrint('Error loading file mentions: $e');
      fileMentions = [];
    } finally {
      isLoadingFileMentions = false;
      onStateChanged?.call();
    }
  }

  bool get canSubmit {
    return selectedMachineId != null &&
        directoryController.text.trim().isNotEmpty &&
        isAgentTypeSelectable(selectedAgentType) &&
        isMachineOnline(getSelectedMachine()) &&
        !isSubmitting;
  }

  Future<void> pickImageFromLibrary() => _pickImage(ImageSource.gallery);
  Future<void> takePhotoAndAttach() => _pickImage(ImageSource.camera);

  Future<void> _pickImage(ImageSource source) async {
    try {
      final picked = await ImagePicker().pickImage(
        source: source,
        maxWidth: 2048,
        maxHeight: 2048,
        imageQuality: 85,
      );
      if (picked == null) return;
      pendingAttachments.add(PendingAttachment(localPath: picked.path));
      onStateChanged?.call();
    } catch (e) {
      debugPrint('Error picking image: $e');
    }
  }

  Future<void> pickFilesAndAttach() async {
    try {
      final result = await FilePicker.platform
          .pickFiles(allowMultiple: true, withData: false);
      if (result == null) return;
      for (final f in result.files) {
        final path = f.path;
        if (path == null) continue;
        pendingAttachments.add(PendingAttachment(
          localPath: path,
          filename: f.name,
          isImage: isImageFilename(f.name),
        ));
      }
      onStateChanged?.call();
    } catch (e) {
      debugPrint('Error picking files: $e');
    }
  }

  void removePendingAttachment(PendingAttachment attachment) {
    pendingAttachments.remove(attachment);
    onStateChanged?.call();
  }

  /// Uploads the picked attachments against the just-created [instanceId] and
  /// returns the successful attachment ids. Deferred from pick time because
  /// /api/v1/attachments requires an instance to scope against; failures are
  /// dropped so a flaky upload doesn't sink the already-created session.
  Future<List<String>> uploadPendingAttachments(String instanceId) async {
    final ids = <String>[];
    for (final a in pendingAttachments) {
      final result = await actions.apiUploadAttachment(
          instanceId, a.localPath, a.filename);
      if (result is Map && result['id'] != null) {
        ids.add(result['id'] as String);
      }
    }
    return ids;
  }

  /// The folder's part below the repo root carries into the worktree. The
  /// daemon's main path is the authority on where the root is, a linked project
  /// folder the fallback.
  WorktreeSpawn get _launch {
    final directory = directoryController.text.trim();
    final mainPath = repoListing?.mainPath;
    final subpath = (mainPath == null ? null : relativeSubpath(directory, mainPath, _selectedMachineHomeDir)) ?? directoryProject?.subpath ?? '';
    return resolveWorktreeSpawn(
      mode: worktreeMode,
      baseDirectory: directory,
      subpath: subpath,
      selectedWorktreePath: selectedWorktreePath,
    );
  }

  /// Polls for instance ID via SSE stream after spawning. When
  /// [includePromptInSpawn] is false the session spawns idle (no --prompt) so
  /// the caller can send the prompt together with attachments as the first
  /// message once the instance exists (attachments can't ride the spawn).
  Future<Map<String, dynamic>> startSession(
      {bool includePromptInSpawn = true}) async {
    if (!canSubmit) {
      return {'success': false, 'error': 'Please fill in all required fields'};
    }

    isSubmitting = true;
    onStateChanged?.call();

    try {
      final directory = directoryController.text.trim();
      final prompt = includePromptInSpawn ? composeFirstMessage() : '';

      // Still fed for the automation editor's folder list; the new-session
      // picker itself lists projects now.
      FFAppState().addToCachedDirectories(directory);

      final cfg = sessionConfig;
      final extraMetadata = cfg?.toSpawnMetadata();
      final spawn = _launch;
      final result = await actions.apiSpawnSession(
        selectedMachineId!,
        spawn.directory,
        agent: selectedAgentType ?? 'claude',
        prompt: prompt,
        extraMetadata: extraMetadata,
        worktree: spawn.worktree,
      );

      return result;
    } catch (e) {
      return {'success': false, 'error': e.toString()};
    } finally {
      isSubmitting = false;
      onStateChanged?.call();
    }
  }

  void cancelInstanceStream() {
    _instanceStreamSubscription?.cancel();
    _instanceStreamSubscription = null;
  }

  @override
  void dispose() {
    _disposed = true;
    pickerLists.dispose();
    _refreshTimer?.cancel();
    _instanceStreamSubscription?.cancel();
    _directoryDebounceTimer?.cancel();
    disposeFileMentionMixin();
    disposeComposerReferenceMixin();
    _voiceElapsedTimer?.cancel();
    directoryController.dispose();
    directoryFocusNode.dispose();
    promptController.dispose();
    promptFocusNode.dispose();
    voiceTranscriptionProvider.dispose();
  }
}
