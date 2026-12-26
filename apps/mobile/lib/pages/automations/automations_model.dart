import 'dart:async';

import 'package:flutter/material.dart';

import '/backend/agent_catalog.dart';
import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/automation_schedule_filter.dart';
import '/custom_code/utils/automation_sort.dart';
import '/custom_code/utils/automation_utils.dart' as autils;
import '/custom_code/utils/machine_utils.dart';
import '/custom_code/utils/worktree_selection.dart';
import '/custom_code/utils/task_utils.dart' as tutils show kNoProjectFilter;
import '/flutter_flow/flutter_flow_util.dart';
import '/pages/common/filter_panel.dart' show filterByProject;
import 'automations_widget.dart' show AutomationsWidget;

class AutomationsModel extends FlutterFlowModel<AutomationsWidget> {
  /// Set while the Automations tab exists, so an automation edited from a link
  /// changes that tab's list.
  static AutomationsModel? ofTab;

  List<dynamic> automations = [];
  List<dynamic> machines = [];
  List<dynamic> projects = [];
  AgentCatalog agentCatalog = agentCatalogFallback();
  bool isLoading = true;
  bool hasError = false;

  /// 'all' | 'active' | 'paused' | 'completed' (see `automationState`)
  String filter = 'all';

  /// null → all projects; [tutils.kNoProjectFilter] → filed nowhere; otherwise
  /// a project id, matched against the automation's derived `project_id`.
  String? projectFilter;

  ScheduleFilter scheduleFilter = ScheduleFilter.all;

  AutomationSort sort = const AutomationSort();

  /// Automation id with an in-flight run-now/toggle/delete, for row spinners.
  String? busyId;

  VoidCallback? _notify;
  void setNotify(VoidCallback cb) => _notify = cb;

  /// Ticks on every change, for views outside the page, such as the open
  /// filter panel.
  final ValueNotifier<int> changes = ValueNotifier<int>(0);

  void _bump() {
    _notify?.call();
    changes.value++;
  }

  Future<void>? _loading;

  /// When each automation was last edited here, on [_editClock]. A read that
  /// was out at that moment keeps the local row: its answer may predate the edit.
  final Map<String, int> _editedAt = {};
  int _editClock = 0;

  /// Automations with an edit request out.
  final Set<String> _editing = {};

  @override
  void initState(BuildContext context) => restoreSavedSort();

  void restoreSavedSort() {
    sort = AutomationSort.fromJson(FFAppState().userPreferences.automationsSort);
  }

  @override
  void dispose() => changes.dispose();

  List<dynamic> get _inProject =>
      filterByProject(automations, projectFilter, autils.automationProjectId);

  List<dynamic> get filteredAutomations => sortAutomations(
        _inProject
            .where((a) => filter == 'all' || autils.automationState(a) == filter)
            .where((a) => matchesScheduleFilter(a, scheduleFilter))
            .toList(),
        sort,
      );

  List<ScheduleFilter> get recurringFilterOptions =>
      recurringOptions(_inProject, scheduleFilter);

  bool get isFiltered =>
      filter != 'all' ||
      projectFilter != null ||
      scheduleFilter != ScheduleFilter.all;

  void setFilter(String value) {
    filter = value;
    _bump();
  }

  void setProjectFilter(String? projectId) {
    projectFilter = projectId;
    _bump();
  }

  void setScheduleFilter(ScheduleFilter value) {
    scheduleFilter = value;
    _bump();
  }

  void clearFilters() {
    filter = 'all';
    projectFilter = null;
    scheduleFilter = ScheduleFilter.all;
    _bump();
  }

  void pickSort(AutomationSortField field) {
    sort = AutomationSort(
      field: field,
      descending: field == sort.field && field != AutomationSortField.manual
          ? !sort.descending
          : sort.descending,
    );
    FFAppState().updateUserPreferences((p) => p..automationsSort = sort.toJson());
    _bump();
  }

  dynamic automationById(String id) => automations.firstWhere((a) => autils.automationId(a) == id, orElse: () => null);

  Future<dynamic> findAutomation(String id) async {
    final loaded = automationById(id);
    if (loaded != null) return loaded;
    await load();
    return automationById(id);
  }

  dynamic machineById(String id) => machines.firstWhere(
        (m) => machineId(m) == id,
        orElse: () => null,
      );

  /// Reads the list, the machines and the projects. A call while a read is out
  /// joins it instead of sending another.
  Future<void> load() => _loading ??= _load().whenComplete(() => _loading = null);

  Future<void> _load() async {
    isLoading = automations.isEmpty;
    _bump();
    final since = _editClock;
    final results = await Future.wait<dynamic>([
      actions.apiGetAutomations(),
      actions.apiGetMachinesOrNull(),
      actions.apiGetProjects(),
    ]);
    final fetched = results[0] as List<dynamic>?;
    // A failed read keeps what was loaded before: the filter's projects, and
    // the machines the "new" button needs.
    if (results[1] != null) machines = sortMachinesByStatus(results[1]);
    if (results[2] != null) projects = results[2] as List<dynamic>;
    if (fetched == null) {
      hasError = automations.isEmpty;
    } else {
      automations = _mergeRead(fetched, since);
      hasError = false;
    }
    isLoading = false;
    _bump();
    // SWR catalog refresh — the baked-in fallback keeps the editor renderable.
    unawaited(loadCatalog());
  }

  void _markEdited(String id) => _editedAt[id] = ++_editClock;

  /// [fetched], except for automations edited here since [since] or still being
  /// edited: those keep their local row, or stay gone if deleted here.
  List<dynamic> _mergeRead(List<dynamic> fetched, int since) {
    final mine = {
      ..._editing,
      for (final e in _editedAt.entries)
        if (e.value > since) e.key,
    };
    if (mine.isEmpty) return fetched;
    final local = {for (final a in automations) autils.automationId(a): a};
    final fetchedIds = fetched.map(autils.automationId).toSet();
    return [
      for (final a in automations)
        if (mine.contains(autils.automationId(a)) && !fetchedIds.contains(autils.automationId(a))) a,
      for (final a in fetched)
        if (!mine.contains(autils.automationId(a)))
          a
        else if (local.containsKey(autils.automationId(a)))
          local[autils.automationId(a)],
    ];
  }

  Future<T> _edit<T>(String id, Future<T> Function() request) async {
    _editing.add(id);
    _markEdited(id);
    try {
      return await request();
    } finally {
      _editing.remove(id);
      _markEdited(id);
    }
  }

  Future<void> loadCatalog() async {
    agentCatalog = await actions.apiGetAgentCatalog();
    _bump();
  }

  /// Optimistic pause/resume. Toggling `enabled` alone deliberately does not
  /// recompute the schedule server-side, so a paused one-time automation keeps
  /// its fire time, and a completed one has none to resume from.
  Future<bool> toggleEnabled(dynamic automation) async {
    if (autils.isAutomationCompleted(automation)) return false;
    final id = autils.automationId(automation);
    final next = !autils.automationEnabled(automation);
    void setEnabled(bool enabled) {
      automations = [
        for (final a in automations)
          if (autils.automationId(a) == id)
            {...(a as Map), 'enabled': enabled}
          else
            a,
      ];
      _bump();
    }

    setEnabled(next);
    final updated = await _edit(id, () => actions.apiUpdateAutomation(id, {'enabled': next}));
    if (updated == null) {
      setEnabled(!next);
      await load();
      return false;
    }
    _replace(updated);
    return true;
  }

  Future<bool> deleteAutomation(String id) async {
    busyId = id;
    _bump();
    final ok = await _edit(id, () => actions.apiDeleteAutomation(id));
    busyId = null;
    if (ok) {
      automations =
          automations.where((a) => autils.automationId(a) != id).toList();
    }
    _bump();
    return ok;
  }

  Future<Map<String, dynamic>?> createAutomation(
      Map<String, dynamic> body) async {
    final created = await actions.apiCreateAutomation(body);
    if (created != null) {
      _markEdited(autils.automationId(created));
      automations = [created, ...automations];
      _bump();
    }
    return created;
  }

  Future<Map<String, dynamic>?> updateAutomation(
      String id, Map<String, dynamic> body) async {
    final updated = await _edit(id, () => actions.apiUpdateAutomation(id, body));
    if (updated != null) _replace(updated);
    return updated;
  }

  /// Client-side "Run now": spawn the session over the daemon WS RPC (the
  /// same path the web uses), then record the outcome on the automation.
  /// Returns `{'status': 'fired'|'missed_offline'|'failed', 'instanceId'?}`.
  Future<Map<String, dynamic>> runNow(dynamic automation) async {
    final id = autils.automationId(automation);
    busyId = id;
    _bump();
    try {
      final sessionId = autils.automationTargetSessionId(automation);
      if (sessionId != null) {
        return await _runInSession(id, sessionId, autils.automationPrompt(automation));
      }
      final cfg =
          SessionConfig.fromJson(autils.automationSessionConfig(automation));
      final wt = autils.automationWorktree(automation);
      final mode = switch (wt?['mode']) {
        'new' => WorktreeMode.newWorktree,
        'existing' => WorktreeMode.existing,
        _ => WorktreeMode.none,
      };
      final spawn = resolveWorktreeSpawn(
        mode: mode,
        baseDirectory: autils.automationDirectory(automation),
        selectedWorktreePath: wt?['path'] as String?,
      );
      final result = await actions.apiSpawnSession(
        autils.automationMachineId(automation),
        spawn.directory,
        agent: cfg.agent,
        prompt: autils.automationPrompt(automation),
        extraMetadata: cfg.toSpawnMetadata(),
        worktree: spawn.worktree,
        // A linked automation runs its saved agent, the same as a scheduled
        // fire: the server adds the agent's instructions and stamps the session.
        agentProfileId: autils.automationAgentProfileId(automation),
      );
      String status;
      String? detail;
      String? instanceId;
      if (result['success'] == true) {
        status = 'fired';
        instanceId = result['agentInstanceId']?.toString();
      } else {
        final error = (result['error'] ?? '').toString();
        final offline =
            error.contains('no_handler') || error.contains('not_connected');
        status = offline ? 'missed_offline' : 'failed';
        detail = error;
      }
      await actions.apiRecordAutomationRun(
        id,
        status: status,
        agentInstanceId: instanceId,
        detail: detail,
      );
      return {
        'status': status,
        if (instanceId != null) 'instanceId': instanceId,
      };
    } finally {
      busyId = null;
      _bump();
      unawaited(_refreshOne(id));
    }
  }

  /// "Run now" on an automation that runs in a session continues it the way
  /// the scheduler does: the prompt as a message while its agent is live, else
  /// a resume carrying the prompt (and a message after all if the daemon finds
  /// the agent still running).
  Future<Map<String, dynamic>> _runInSession(
      String id, String sessionId, String prompt) async {
    String status = 'fired';
    String? detail;
    final instance = await actions.apiGetInstanceById(sessionId);
    if (instance is! Map) {
      status = 'failed';
      detail = 'session not found';
    } else {
      var send = instance['live_state'] == actions.kLiveStateLive;
      if (!send) {
        final config = instance['session_config'] is Map
            ? Map<String, dynamic>.from(instance['session_config'] as Map)
            : null;
        final metadata = instance['instance_metadata'] is Map
            ? Map<String, dynamic>.from(instance['instance_metadata'] as Map)
            : null;
        final resumed = await actions.apiResumeSession(
          instance['machine_id']?.toString() ?? '',
          sessionId,
          actions.resumeExpandProjectPath(
            instance['project']?.toString() ?? '',
            instance['home_dir']?.toString(),
          ),
          agent: actions.resumeAgentSlug(
            instance['agent_type_name']?.toString(),
            sessionConfig: config,
          ),
          agentSessionId: actions.resumeAgentSessionHandle(metadata),
          sessionConfig: config,
          prompt: prompt,
        );
        if (resumed['success'] != true) {
          final error = (resumed['error'] ?? '').toString();
          final code = (resumed['errorCode'] ?? '').toString();
          final offline = code == 'no_handler' ||
              error.contains('no_handler') ||
              error.contains('not_connected');
          status = offline ? 'missed_offline' : 'failed';
          detail = error;
        } else {
          actions.markResumed(sessionId);
          send = resumed['alreadyRunning'] == true;
        }
      }
      if (send && await actions.apiChatWithAgent(sessionId, prompt) == null) {
        status = 'failed';
        detail = 'could not send the prompt';
      }
    }
    await actions.apiRecordAutomationRun(
      id,
      status: status,
      agentInstanceId: instance is Map ? sessionId : null,
      detail: detail,
    );
    return {'status': status, 'instanceId': sessionId};
  }

  void _replace(Map<String, dynamic> updated) {
    final id = autils.automationId(updated);
    automations = [
      for (final a in automations)
        if (autils.automationId(a) == id) updated else a,
    ];
    _bump();
  }

  /// Refresh a single row's server-derived fields (last_run_*, next_run_at)
  /// after a run-now without reloading the whole list.
  Future<void> _refreshOne(String id) async {
    final since = _editClock;
    final fresh = await actions.apiGetAutomations();
    if (fresh == null) return;
    automations = _mergeRead(fresh, since);
    _bump();
  }
}
