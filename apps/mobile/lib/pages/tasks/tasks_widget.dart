import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';
import 'package:scrollable_positioned_list/scrollable_positioned_list.dart';

import '/components/floating_tab_bar.dart';
import '/components/motion.dart';
import '/custom_code/utils/task_relation.dart';
import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/l10n/app_localizations.dart';
import '/pages/common/session_actions.dart';
import '/pages/main_tabs/main_tabs_controller.dart';
import 'open_task.dart';
import 'task_card.dart';
import 'task_edit_sheet.dart';
import 'task_filter_panel.dart';
import 'task_glyphs.dart';
import 'task_l10n.dart';
import 'tasks_model.dart';
export 'tasks_model.dart';

/// The human task backlog, ported from the web dashboard. A list grouped by
/// status (collapsible sections), with create/edit via a bottom sheet and a
/// "Start session" bridge that hands a task to the New Session flow. Entry
/// point: the checklist icon in the Home header.
class TasksWidget extends StatefulWidget {
  const TasksWidget({super.key});

  static String routeName = 'Tasks';
  static String routePath = '/tasks';

  @override
  State<TasksWidget> createState() => _TasksWidgetState();
}

class _TasksWidgetState extends State<TasksWidget> with WidgetsBindingObserver {
  late TasksModel _model;
  final scaffoldKey = GlobalKey<ScaffoldState>();
  final GlobalKey _filterButtonKey = GlobalKey();
  final ItemScrollController _scrollController = ItemScrollController();

  bool? _tabShowing;
  bool _wentAway = false;

  @override
  void initState() {
    super.initState();
    TasksModel.ofTab = _model = createModel(context, () => TasksModel());
    _model.setNotify(() {
      if (mounted) safeSetState(() {});
    });
    logFirebaseEvent('screen_view', parameters: {'screen_name': 'Tasks'});
    MainTabsController.instance.openTaskId.addListener(_onOpenTaskRequested);
    MainTabsController.instance.openTasksProjectId.addListener(_consumePendingProject);
    WidgetsBinding.instance.addObserver(this);
    // A board asked for before this tab first built: narrow before the first
    // load, so the list paints already filtered.
    _consumePendingProject();
    SchedulerBinding.instance.addPostFrameCallback((_) async {
      await _model.load();
      // Handle a search "open task" that arrived before this tab first built.
      _consumePendingOpenTask();
    });
  }

  /// Narrows the list to the project Home asked for ("Shared with me").
  void _consumePendingProject() {
    final id = MainTabsController.instance.openTasksProjectId.value;
    if (id == null || id.isEmpty || !mounted) return;
    MainTabsController.instance.openTasksProjectId.value = null;
    _model.setProjectFilter(id);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final shown = Visibility.of(context);
    final cameBack = _tabShowing == false && shown;
    _tabShowing = shown;
    if (cameBack) {
      SchedulerBinding.instance.addPostFrameCallback((_) {
        if (mounted) _model.load();
      });
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      _wentAway = true;
    } else if (state == AppLifecycleState.resumed && _wentAway) {
      _wentAway = false;
      if (_tabShowing ?? false) _model.load();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    MainTabsController.instance.openTaskId.removeListener(_onOpenTaskRequested);
    MainTabsController.instance.openTasksProjectId.removeListener(_consumePendingProject);
    if (TasksModel.ofTab == _model) TasksModel.ofTab = null;
    _model.dispose();
    super.dispose();
  }

  void _onOpenTaskRequested() => _consumePendingOpenTask();

  int _openRequest = 0;

  Future<void> _consumePendingOpenTask() async {
    final id = MainTabsController.instance.openTaskId.value;
    if (id == null || id.isEmpty || !mounted) return;
    MainTabsController.instance.openTaskId.value = null;
    final request = ++_openRequest;
    final task = await _model.findTask(id);
    if (!mounted || request != _openRequest) return;
    if (task == null) return showTaskNotFound(context);
    await openTaskSheet(context, _model, task);
  }

  // --- actions ---------------------------------------------------------------

  /// Where a newly-created task lands: the project being filtered on, if any,
  /// otherwise No project.
  String? _defaultProjectId() {
    final filter = _model.projectFilter;
    return filter == tutils.kNoProjectFilter ? null : filter;
  }

  Future<void> _createTask() async {
    HapticFeedback.lightImpact();
    final values = await showTaskEditSheet(
      context: context,
      task: null,
      projects: _model.projects,
      labels: _model.labels,
      defaultProjectId: _defaultProjectId(),
    );
    if (!mounted || values == null) return;
    final created = await _model.createTask(values);
    if (!mounted) return;
    final l10n = AppLocalizations.of(context);
    if (created == null) {
      await SessionActions.showSnack(context, l10n.tasksSaveFailed);
      return;
    }
    _revealTask(tutils.taskId(created));
    await SessionActions.showSnack(context, l10n.tasksTaskCreated);
  }

  /// Brings the task with [id] into view after it was created: unfolds its
  /// section and scrolls the list to it. Does nothing when a filter hides it
  /// (the "Task created" snack is then the only feedback).
  void _revealTask(String id) {
    if (id.isEmpty) return;
    final task = _model.filteredTasks.firstWhere(
      (t) => tutils.taskId(t) == id,
      orElse: () => null,
    );
    if (task == null) return;
    _model.expandSection(tutils.taskStatus(task));
    // Wait for the rebuild that adds the row (or unfolds its section); a frame
    // is requested explicitly because nothing else may be pending.
    SchedulerBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scrollController.isAttached) return;
      final rows = tutils.flattenTaskRows(
          tutils.groupTasksByStatus(_model.filteredTasks), _model.collapsed);
      final index = tutils.indexOfTaskRow(rows, id);
      if (index < 0) return;
      _scrollController.scrollTo(
        index: index,
        alignment: 0.15,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeInOut,
      );
    });
    SchedulerBinding.instance.ensureVisualUpdate();
  }

  /// Anchored filter/display dropdown under the header icon; see
  /// `task_filter_panel.dart`.
  Future<void> _showFilterMenu() async {
    HapticFeedback.lightImpact();
    await showTaskFilterPanel(
      context: context,
      model: _model,
      onStateChanged: () {
        if (mounted) setState(() {});
      },
      anchorKey: _filterButtonKey,
    );
  }

  void _clearFilters() {
    HapticFeedback.lightImpact();
    _model.clearFilters();
  }

  // --- build -----------------------------------------------------------------

  @override
  Widget build(BuildContext context) {
    context.watch<FFAppState>();
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);

    return Scaffold(
      key: scaffoldKey,
      backgroundColor: theme.secondaryBackground,
      appBar: AppBar(
        backgroundColor: theme.secondaryBackground,
        // Rendered as a tab inside the main shell — no back button.
        automaticallyImplyLeading: false,
        title: Text(
          l10n.tasksTitle,
          style: theme.titleLarge.override(
            font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w500),
            letterSpacing: 0.0,
            fontWeight: FontWeight.w500,
          ),
        ),
        titleSpacing: 24.0,
        centerTitle: false,
        elevation: 0.0,
        actions: [
          Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(0.0, 0.0, 8.0, 0.0),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  key: _filterButtonKey,
                  child: FlutterFlowIconButton(
                    borderRadius: 10.0,
                    borderWidth: 0.0,
                    buttonSize: 40.0,
                    fillColor: Colors.transparent,
                    icon: Icon(
                      Icons.filter_list_rounded,
                      color: _model.isFiltered
                          ? theme.primary
                          : theme.primaryText,
                      size: 22.0,
                    ),
                    onPressed: _showFilterMenu,
                  ),
                ),
                FlutterFlowIconButton(
                  borderRadius: 10.0,
                  borderWidth: 0.0,
                  buttonSize: 40.0,
                  fillColor: Colors.transparent,
                  icon: Icon(Icons.add_rounded,
                      color: theme.primaryText, size: 24.0),
                  onPressed: _createTask,
                ),
              ],
            ),
          ),
        ],
      ),
      body: SafeArea(bottom: false, child: LoadedBody(loading: _isFirstLoad, child: _buildBody(theme, l10n))),
    );
  }

  bool get _isFirstLoad => _model.isLoading && _model.tasks.isEmpty;

  Widget _buildBody(FlutterFlowTheme theme, AppLocalizations l10n) {
    if (_isFirstLoad) {
      return Center(
        child: CircularProgressIndicator(
          valueColor: AlwaysStoppedAnimation<Color>(theme.primary),
        ),
      );
    }
    if (_model.hasError && _model.tasks.isEmpty) {
      return _MessageState(
        icon: Icons.cloud_off_rounded,
        title: l10n.tasksCouldNotLoad,
        subtitle: l10n.tasksPullToRefresh,
        onRetry: () => _model.load(),
        cta: l10n.commonRetry,
        ctaIcon: Icons.refresh_rounded,
        onCta: () => _model.load(),
      );
    }
    final visible = _model.filteredTasks;
    final labelFiltered = _model.activeLabelFilter.isNotEmpty;
    if (visible.isEmpty && (_model.relationFilter.isNotEmpty || labelFiltered)) {
      // Only when nothing else narrows the list is "nothing waits on you" true.
      final waitingOnly = _model.projectFilter == null && !labelFiltered && _model.relationFilter.length == 1 && _model.relationFilter.contains(kTaskRelationWaiting);
      return _MessageState(
        icon: Icons.checklist_rounded,
        title: waitingOnly ? l10n.tasksNothingWaitingOnYou : l10n.tasksNoMatchingTasks,
        onRetry: () => _model.load(),
        cta: l10n.tasksClearFilters,
        ctaIcon: Icons.filter_list_off_rounded,
        onCta: _clearFilters,
      );
    }
    if (visible.isEmpty) {
      return _MessageState(
        icon: Icons.checklist_rounded,
        title: l10n.tasksNoTasksTitle,
        subtitle: l10n.tasksNoTasksSubtitle,
        onRetry: () => _model.load(),
        cta: l10n.tasksNewTask,
        onCta: _createTask,
      );
    }

    final rows = tutils.flattenTaskRows(
        tutils.groupTasksByStatus(visible), _model.collapsed);

    return RefreshIndicator(
      color: theme.primary,
      onRefresh: () => _model.load(),
      child: ScrollablePositionedList.builder(
        itemScrollController: _scrollController,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: EdgeInsets.only(
            top: 4.0, bottom: floatingTabBarBottomInset(context)),
        itemCount: rows.length,
        itemBuilder: (context, i) {
          final row = rows[i];
          if (row.isHeader) {
            return _buildSectionHeader(
                theme, l10n, row.status, row.count, row.collapsed);
          }
          final t = row.task;
          return TaskCard(
            task: t,
            project: _model.projectById(tutils.taskProjectId(t)),
            showStatus: _model.showStatus,
            showPriority: _model.showPriority,
            showProject: _model.showProject,
            showLabels: _model.showLabels,
            viewerId: _model.viewerId,
            onTap: () => openTaskSheet(context, _model, t),
          );
        },
      ),
    );
  }

  Widget _buildSectionHeader(FlutterFlowTheme theme, AppLocalizations l10n,
      String status, int count, bool collapsed) {
    return InkWell(
      onTap: () {
        HapticFeedback.selectionClick();
        _model.toggleCollapsed(status);
      },
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 6.0),
        child: Row(
          children: [
            AnimatedRotation(
              turns: collapsed ? -0.25 : 0.0,
              duration: Motion.chevron,
              child: Icon(Icons.keyboard_arrow_down_rounded,
                  color: theme.secondaryText, size: 20.0),
            ),
            const SizedBox(width: 6.0),
            TaskStatusIcon(status: status, size: 14.0),
            const SizedBox(width: 8.0),
            Text(
              taskStatusLabel(l10n, status),
              style: theme.titleSmall.override(
                font: GoogleFonts.sourceSans3(),
                color: theme.primaryText,
                letterSpacing: 0.0,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(width: 8.0),
            Text(
              '$count',
              style: theme.labelMedium.override(
                font: GoogleFonts.sourceSans3(),
                color: theme.secondaryText,
                letterSpacing: 0.0,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Full-screen loading/empty/error state, wrapped in a scrollable so pull-to-
/// refresh works even when the list is empty (matches the Machines page).
class _MessageState extends StatelessWidget {
  const _MessageState({
    required this.icon,
    required this.title,
    this.subtitle,
    required this.onRetry,
    this.cta,
    this.ctaIcon = Icons.add_rounded,
    this.onCta,
  });

  final IconData icon;
  final String title;
  final String? subtitle;
  final Future<void> Function() onRetry;

  /// Optional call-to-action button under the subtitle (e.g. "New task").
  final String? cta;
  final IconData ctaIcon;
  final VoidCallback? onCta;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return RefreshIndicator(
      color: theme.primary,
      onRefresh: onRetry,
      child: LayoutBuilder(
        builder: (context, constraints) => SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: Padding(
              padding: const EdgeInsets.all(32.0),
              child: Align(
                alignment: const Alignment(0.0, -0.35),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(icon, size: 56.0, color: theme.secondaryText),
                    const SizedBox(height: 16.0),
                    Text(
                      title,
                      textAlign: TextAlign.center,
                      style: theme.titleMedium.override(
                        font: GoogleFonts.sourceSans3(),
                        color: theme.primaryText,
                        letterSpacing: 0.0,
                      ),
                    ),
                    if (subtitle != null) ...[
                      const SizedBox(height: 8.0),
                      Text(
                        subtitle!,
                        textAlign: TextAlign.center,
                        style: theme.bodyMedium.override(
                          font: GoogleFonts.sourceSans3(),
                          color: theme.secondaryText,
                          letterSpacing: 0.0,
                        ),
                      ),
                    ],
                    if (cta != null && onCta != null) ...[
                      const SizedBox(height: 20.0),
                      TextButton.icon(
                        onPressed: onCta,
                        style: TextButton.styleFrom(
                          backgroundColor: theme.primary,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(
                              horizontal: 18.0, vertical: 10.0),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12.0),
                          ),
                        ),
                        icon: Icon(ctaIcon, size: 20.0),
                        label: Text(
                          cta!,
                          style: theme.bodyMedium.override(
                            font: GoogleFonts.sourceSans3(),
                            color: Colors.white,
                            letterSpacing: 0.0,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
