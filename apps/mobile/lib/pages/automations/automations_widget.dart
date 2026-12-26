import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';

import '/components/floating_tab_bar.dart';
import '/custom_code/utils/automation_utils.dart' as autils;
import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/l10n/app_localizations.dart';
import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/plan_limit.dart';
import '/pages/common/open_reference.dart';
import '/pages/common/session_actions.dart';
import '/pages/confirm_dialog/confirm_dialog_widget.dart';
import '/pages/main_tabs/main_tabs_controller.dart';
import 'automation_actions_sheet.dart';
import 'automation_card.dart';
import 'automation_edit_sheet.dart';
import 'automation_filter_panel.dart';
import 'automations_model.dart';
import 'open_automation.dart';
export 'automations_model.dart';

/// Scheduled agent runs, ported from the web dashboard's Automation tab. The
/// server computes all fire times; this page only edits the stored schedule.
/// Rendered as a tab inside the main shell.
class AutomationsWidget extends StatefulWidget {
  const AutomationsWidget({super.key});

  static String routeName = 'Automations';
  static String routePath = '/automations';

  @override
  State<AutomationsWidget> createState() => _AutomationsWidgetState();
}

class _AutomationsWidgetState extends State<AutomationsWidget>
    with WidgetsBindingObserver {
  late AutomationsModel _model;
  final scaffoldKey = GlobalKey<ScaffoldState>();
  final GlobalKey _filterButtonKey = GlobalKey();

  /// Whether this is the tab on screen. The shell keeps every tab it has
  /// shown alive in an IndexedStack, which reports the others as not visible.
  bool? _shown;
  bool _wentAway = false;

  @override
  void initState() {
    super.initState();
    AutomationsModel.ofTab = _model = createModel(context, () => AutomationsModel());
    _model.setNotify(() {
      if (mounted) safeSetState(() {});
    });
    logFirebaseEvent('screen_view', parameters: {'screen_name': 'Automations'});
    MainTabsController.instance.openAutomationId
        .addListener(_onOpenAutomationRequested);
    WidgetsBinding.instance.addObserver(this);
    SchedulerBinding.instance.addPostFrameCallback((_) async {
      await _model.load();
      // Handle a search "open automation" that arrived before first build.
      _consumePendingOpenAutomation();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final shown = Visibility.of(context);
    final cameBack = _shown == false && shown;
    _shown = shown;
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
      if (_shown ?? false) _model.load();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    MainTabsController.instance.openAutomationId
        .removeListener(_onOpenAutomationRequested);
    if (AutomationsModel.ofTab == _model) AutomationsModel.ofTab = null;
    _model.dispose();
    super.dispose();
  }

  void _onOpenAutomationRequested() => _consumePendingOpenAutomation();

  int _openRequest = 0;

  Future<void> _consumePendingOpenAutomation() async {
    final id = MainTabsController.instance.openAutomationId.value;
    if (id == null || id.isEmpty || !mounted) return;
    MainTabsController.instance.openAutomationId.value = null;
    final request = ++_openRequest;
    final automation = await _model.findAutomation(id);
    if (!mounted || request != _openRequest) return;
    if (automation == null) {
      return SessionActions.showSnack(context, AppLocalizations.of(context).automationsNotFound);
    }
    await openAutomationEditor(context, _model, automation);
  }

  // --- actions ---------------------------------------------------------------

  Future<void> _create() async {
    HapticFeedback.lightImpact();
    final body = await showAutomationEditSheet(
      context: context,
      automation: null,
      machines: _model.machines,
      catalog: _model.agentCatalog,
    );
    if (!mounted || body == null) return;
    try {
      final created = await _model.createAutomation({...body, 'enabled': true});
      if (created == null && mounted) {
        await SessionActions.showSnack(
            context, AppLocalizations.of(context).automationsSaveFailed);
      }
    } catch (e) {
      // Out of automations on this plan. Say what the server said, then offer
      // the upgrade — a bare "save failed" would read as a bug.
      final denial = planLimitFromError(e);
      if (denial == null) rethrow;
      if (!mounted) return;
      await SessionActions.showSnack(context, denial.detail, waitTime: 4000);
      if (!mounted) return;
      await actions.registerSuperWallEvent(context, 'automations', '', true);
    }
  }

  Future<void> _confirmDelete(dynamic automation) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (_) => Dialog(
            backgroundColor: Colors.transparent,
            child: ConfirmDialogWidget(
              title: l10n.automationsDeleteConfirmTitle,
              content: l10n.automationsDeleteConfirmBody,
            ),
          ),
        ) ??
        false;
    if (!confirmed || !mounted) return;
    HapticFeedback.mediumImpact();
    final ok = await _model.deleteAutomation(autils.automationId(automation));
    if (mounted) {
      await SessionActions.showSnack(
          context, ok ? l10n.automationsDeleted : l10n.automationsSaveFailed);
    }
  }

  Future<void> _runNow(dynamic automation) async {
    HapticFeedback.mediumImpact();
    final l10n = AppLocalizations.of(context);
    final result = await _model.runNow(automation);
    if (!mounted) return;
    switch (result['status']) {
      case 'fired':
        await SessionActions.showSnack(context, l10n.automationsRunStarted);
        final instanceId = result['instanceId']?.toString();
        if (instanceId != null && mounted) await openSessionChat(context, instanceId);
        break;
      case 'missed_offline':
        await SessionActions.showSnack(context, l10n.automationsMachineOffline);
        break;
      default:
        await SessionActions.showSnack(context, l10n.automationsRunFailed);
    }
  }

  void _clearFilters() {
    HapticFeedback.lightImpact();
    _model.clearFilters();
  }

  /// Anchored filter dropdown under the header icon (the Tasks filter's panel).
  Future<void> _showFilterMenu() async {
    HapticFeedback.lightImpact();
    await showAutomationFilterPanel(
      context: context,
      model: _model,
      anchorKey: _filterButtonKey,
    );
  }

  Future<void> _showActions(dynamic automation) async {
    final action = await showAutomationActionsSheet(
        context: context, automation: automation);
    if (!mounted || action == null) return;
    switch (action) {
      case AutomationAction.run:
        await _runNow(automation);
      case AutomationAction.toggle:
        await _model.toggleEnabled(automation);
      case AutomationAction.reschedule:
        await openAutomationEditor(context, _model, automation);
      case AutomationAction.delete:
        await _confirmDelete(automation);
    }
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
        automaticallyImplyLeading: false,
        title: Text(
          l10n.automationsTitle,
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
                  onPressed: _create,
                ),
              ],
            ),
          ),
        ],
      ),
      body: SafeArea(bottom: false, child: _buildBody(theme, l10n)),
    );
  }

  Widget _buildBody(FlutterFlowTheme theme, AppLocalizations l10n) {
    if (_model.isLoading && _model.automations.isEmpty) {
      return Center(
        child: CircularProgressIndicator(
          valueColor: AlwaysStoppedAnimation<Color>(theme.primary),
        ),
      );
    }
    if (_model.hasError && _model.automations.isEmpty) {
      return _messageState(
        theme,
        icon: Icons.cloud_off_rounded,
        title: l10n.automationsCouldNotLoad,
        subtitle: l10n.automationsPullToRefresh,
      );
    }
    final visible = _model.filteredAutomations;
    if (visible.isEmpty && _model.isFiltered && _model.automations.isNotEmpty) {
      return _messageState(
        theme,
        icon: Icons.schedule_rounded,
        title: l10n.automationsNoMatching,
        cta: l10n.automationsClearFilters,
        ctaIcon: Icons.filter_list_off_rounded,
        onCta: _clearFilters,
      );
    }
    if (visible.isEmpty) {
      return _messageState(
        theme,
        icon: Icons.schedule_rounded,
        title: l10n.automationsEmptyTitle,
        subtitle: l10n.automationsEmptySubtitle,
        // Only offer to create when a machine exists — an automation needs one
        // to run on. Without a computer connected, the button leads nowhere.
        cta: _model.automations.isEmpty && _model.machines.isNotEmpty
            ? l10n.automationsNew
            : null,
        onCta: _create,
      );
    }
    return RefreshIndicator(
      color: theme.primary,
      onRefresh: () => _model.load(),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: EdgeInsets.only(
            top: 4.0, bottom: floatingTabBarBottomInset(context)),
        children: [
          for (final a in visible)
            AutomationCard(
              automation: a,
              isBusy: _model.busyId == autils.automationId(a),
              onTap: () => openAutomationEditor(context, _model, a),
              onToggleEnabled: () => _model.toggleEnabled(a),
              onShowActions: () => _showActions(a),
            ),
        ],
      ),
    );
  }

  /// Loading/empty/error state wrapped in a scrollable so pull-to-refresh
  /// still works when the list is empty (matches the Tasks page).
  Widget _messageState(
    FlutterFlowTheme theme, {
    required IconData icon,
    required String title,
    String? subtitle,
    String? cta,
    IconData ctaIcon = Icons.add_rounded,
    VoidCallback? onCta,
  }) {
    return RefreshIndicator(
      color: theme.primary,
      onRefresh: () => _model.load(),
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
                        subtitle,
                        textAlign: TextAlign.center,
                        style: theme.bodyMedium.override(
                          font: GoogleFonts.sourceSans3(),
                          color: theme.secondaryText,
                          letterSpacing: 0.0,
                        ),
                      ),
                    ],
                    if (cta != null) ...[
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
                          cta,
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
