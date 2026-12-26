import 'dart:async' show unawaited;

import 'package:flutter/material.dart';

import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/task_label_filter.dart';
import '/custom_code/utils/task_relation.dart';
import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_util.dart';
import '/pages/common/filter_panel.dart' show filterByProject;
import 'tasks_widget.dart' show TasksWidget;

/// State for the Tasks list. Fetches tasks + projects + labels over REST, holds
/// the local project, Relation to me and Labels filters, card display options
/// and per-status collapse state (all remembered across launches in
/// `UserPreferences`), and owns the CRUD calls. Tasks/projects/labels are
/// dynamic maps (see `task_utils.dart`).
class TasksModel extends FlutterFlowModel<TasksWidget> {
  /// Set while the Tasks tab exists, so a task opened from a link changes that
  /// tab's list.
  static TasksModel? ofTab;

  List<dynamic> tasks = [];
  List<dynamic> projects = [];
  List<dynamic> labels = [];
  bool isLoading = false;
  bool hasError = false;

  bool _tasksReadOnce = false;

  int _changesStarted = 0;
  int _changesFinished = 0;

  /// null → all projects; otherwise a project id.
  String? projectFilter;

  /// Relation to me values ticked (`kTaskRelations`); a task shows when it
  /// relates to the viewer in any of them. Empty → no relation filter.
  final Set<String> relationFilter = {};

  final Set<String> savedLabelFilter = {};

  /// The signed-in user's backend id, what the relation filter compares
  /// against; null until `GET /auth/me` answers.
  String? viewerId;

  /// Which card properties to show (Display section of the header filter).
  /// Status is off by default since the section grouping already conveys it.
  bool showStatus = false;
  bool showPriority = true;
  bool showProject = true;
  bool showLabels = true;

  /// Statuses whose section is collapsed in the list.
  final Set<String> collapsed = {};

  VoidCallback? _notify;
  void setNotify(VoidCallback cb) => _notify = cb;
  void _bump() {
    _revision.value++;
    _notify?.call();
  }

  final ValueNotifier<int> _revision = ValueNotifier(0);

  Listenable get changes => _revision;

  @override
  void initState(BuildContext context) => restoreSavedView();

  /// Opens the list the way it was left: filters, display options and folded
  /// sections, as saved in `UserPreferences`.
  void restoreSavedView() {
    final prefs = FFAppState().userPreferences;
    projectFilter = prefs.tasksProjectFilter;
    relationFilter
      ..clear()
      ..addAll(knownTaskRelations(prefs.tasksRelationFilter));
    savedLabelFilter
      ..clear()
      ..addAll(prefs.tasksLabelFilter);
    showStatus = prefs.tasksShowStatus;
    showPriority = prefs.tasksShowPriority;
    showProject = prefs.tasksShowProject;
    showLabels = prefs.tasksShowLabels;
    collapsed
      ..clear()
      ..addAll(prefs.tasksCollapsedStatuses);
  }

  void _saveCollapsed() {
    FFAppState().updateUserPreferences((p) => p..tasksCollapsedStatuses = collapsed.toList());
  }

  @override
  void dispose() {}

  Future<void>? _firstLoad;

  Future<void> get firstLoad => _firstLoad ?? load();

  Future<void>? _loadInFlight;
  int? _loadInFlightKeptAt;

  bool get _loadInFlightWillKeepTasks => _loadInFlight != null && _loadInFlightKeptAt == _changesStarted;

  Future<void> load() {
    if (_loadInFlightWillKeepTasks) return _loadInFlight!;
    _loadInFlightKeptAt = _changesStarted == _changesFinished ? _changesStarted : null;
    late final Future<void> run;
    run = _load().whenComplete(() {
      if (identical(_loadInFlight, run)) _loadInFlight = null;
    });
    _loadInFlight = run;
    _firstLoad ??= run;
    return run;
  }

  Future<void> _load() async {
    isLoading = !_tasksReadOnce;
    hasError = false;
    _bump();
    final (fetchedTasks, fetchedProjects, fetchedLabels, viewer) = await (
      _readTasksUnlessChanging(),
      actions.apiGetProjects(),
      actions.apiGetTaskLabels(),
      // Asked once: who the viewer is doesn't change while the page lives.
      viewerId == null ? actions.apiGetCurrentUserId() : Future.value(viewerId),
    ).wait;
    if (fetchedTasks != null) {
      tasks = fetchedTasks;
      _tasksReadOnce = true;
    }
    if (fetchedLabels != null) labels = fetchedLabels;
    viewerId = viewer;
    if (fetchedProjects != null) {
      projects = fetchedProjects;
      dropMissingProjectFilter();
    }
    hasError = !_tasksReadOnce;
    isLoading = false;
    _bump();
  }

  Future<List<dynamic>?> _readTasksUnlessChanging() async {
    final changesFinishedBefore = _changesFinished;
    final fetched = await actions.apiGetTasks();
    return changesFinishedBefore == _changesStarted ? fetched : null;
  }

  /// A remembered project filter can outlive its project (deleted, archived,
  /// another account signed in), which would leave the list empty for no
  /// visible reason: fall back to all projects.
  @visibleForTesting
  void dropMissingProjectFilter() {
    final filter = projectFilter;
    if (filter == null || filter == tutils.kNoProjectFilter) return;
    if (projectById(filter) == null) setProjectFilter(null);
  }

  List<dynamic> get filteredTasks {
    final inProject = filterByProject(tasks, projectFilter, tutils.taskProjectId);
    final labels = activeLabelFilter;
    if (relationFilter.isEmpty && labels.isEmpty) return inProject;
    return inProject
        .where((t) => taskMatchesRelation(t, relationFilter, viewerId) && taskMatchesLabels(t, labels))
        .toList();
  }

  List<dynamic> get labelOptions => taskLabelFilterOptions(labels, tasks);

  Set<String> get activeLabelFilter => activeTaskLabelFilter(savedLabelFilter, labelOptions);

  /// Whether a filter narrows the list (what tints the header's filter icon).
  bool get isFiltered => projectFilter != null || relationFilter.isNotEmpty || activeLabelFilter.isNotEmpty;

  dynamic taskById(String id) => tasks.firstWhere((t) => tutils.taskId(t) == id, orElse: () => null);

  Future<dynamic> findTask(String id) async {
    final loaded = taskById(id);
    if (loaded != null) return loaded;
    await load();
    return taskById(id);
  }

  List<dynamic> subtasksOf(String id) => tasks.where((t) => tutils.taskParentId(t) == id).toList();

  dynamic projectById(String? id) {
    if (id == null) return null;
    for (final p in projects) {
      if (tutils.projectId(p) == id) return p;
    }
    return null;
  }

  /// Creates the task and returns it as the server sent it, or null when the
  /// request failed. The POST answers with the full task, in the same shape as
  /// a list row, so it goes into the list right away; the tasks reload runs
  /// alongside instead of being waited on.
  Future<dynamic> createTask(Map<String, dynamic> values) async {
    final created = await actions.apiCreateTask(
      title: values['title'] as String,
      description: values['description'] as String?,
      projectId: values['project_id'] as String?,
      status: values['status'] as String?,
      priority: values['priority'] as String?,
      labelIds: (values['label_ids'] as List?)?.cast<String>(),
    );
    if (created == null) return null;
    tasks = [...tasks, created];
    _bump();
    unawaited(_refreshTasksAfterCreate(created));
    return created;
  }

  /// Tasks only: creating one changes neither projects nor labels. A lagging
  /// read can miss the new task, so it is added back.
  Future<void> _refreshTasksAfterCreate(dynamic created) async {
    final fresh = await _readTasksUnlessChanging();
    if (fresh == null) return;
    final id = tutils.taskId(created);
    tasks = fresh.any((t) => tutils.taskId(t) == id)
        ? fresh
        : [...fresh, created];
    _bump();
  }

  Future<bool> updateTask(String id, Map<String, dynamic> updates) async {
    _changesStarted++;
    final updated = await actions.apiUpdateTask(id, updates);
    _changesFinished++;
    if (updated == null) return false;
    tasks = [for (final t in tasks) tutils.taskId(t) == id ? updated : t];
    _bump();
    await load();
    return true;
  }

  Future<void> deleteTask(String id) async {
    // Optimistically drop it — the 204 delete can report false through the
    // shared request helper even on success — then reconcile with a reload.
    tasks = tasks.where((t) => tutils.taskId(t) != id).toList();
    _changesStarted++;
    _bump();
    await actions.apiDeleteTask(id);
    _changesFinished++;
    await load();
  }

  void toggleCollapsed(String status) {
    if (!collapsed.remove(status)) collapsed.add(status);
    _saveCollapsed();
    _bump();
  }

  /// Unfolds a section, e.g. so a task just created inside it is on screen.
  void expandSection(String status) {
    if (!collapsed.remove(status)) return;
    _saveCollapsed();
    _bump();
  }

  void setProjectFilter(String? projectId) {
    projectFilter = projectId;
    FFAppState().updateUserPreferences((p) => p..tasksProjectFilter = projectId);
    _bump();
  }

  /// Ticks or unticks one Relation to me value; the others stay as they are.
  void toggleRelation(String relation) {
    if (!relationFilter.remove(relation)) relationFilter.add(relation);
    _saveRelationFilter();
  }

  void clearRelationFilter() {
    if (relationFilter.isEmpty) return;
    relationFilter.clear();
    _saveRelationFilter();
  }

  void _saveRelationFilter() {
    FFAppState().updateUserPreferences((p) => p..tasksRelationFilter = knownTaskRelations(relationFilter));
    _bump();
  }

  void toggleLabel(String id) {
    final next = activeLabelFilter;
    if (!next.remove(id)) next.add(id);
    _saveLabelFilter(next);
  }

  void clearLabelFilter() {
    if (savedLabelFilter.isEmpty) return;
    _saveLabelFilter(const {});
  }

  void _saveLabelFilter(Set<String> ids) {
    savedLabelFilter
      ..clear()
      ..addAll(ids);
    FFAppState().updateUserPreferences((p) => p..tasksLabelFilter = savedLabelFilter.toList());
    _bump();
  }

  void clearFilters() {
    clearRelationFilter();
    clearLabelFilter();
    setProjectFilter(null);
  }

  void setDisplay({bool? status, bool? priority, bool? project, bool? labels}) {
    if (status != null) showStatus = status;
    if (priority != null) showPriority = priority;
    if (project != null) showProject = project;
    if (labels != null) showLabels = labels;
    FFAppState().updateUserPreferences((p) => p
      ..tasksShowStatus = showStatus
      ..tasksShowPriority = showPriority
      ..tasksShowProject = showProject
      ..tasksShowLabels = showLabels);
    _bump();
  }
}
