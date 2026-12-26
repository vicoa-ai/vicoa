import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '/custom_code/utils/automation_schedule_filter.dart';
import '/custom_code/utils/automation_sort.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/common/filter_panel.dart';
import 'automation_l10n.dart';
import 'automations_model.dart';

/// Anchored filter dropdown for the Automations page, the same panel as the
/// Tasks filter, with every section single-select.
Future<void> showAutomationFilterPanel({
  required BuildContext context,
  required AutomationsModel model,
  required GlobalKey anchorKey,
}) {
  return showAnchoredFilterPanel(
    context: context,
    anchorKey: anchorKey,
    builder: (_) => _AutomationFilterPanel(model: model),
  );
}

class _AutomationFilterPanel extends StatefulWidget {
  const _AutomationFilterPanel({required this.model});

  final AutomationsModel model;

  @override
  State<_AutomationFilterPanel> createState() => _AutomationFilterPanelState();
}

class _AutomationFilterPanelState extends State<_AutomationFilterPanel> {
  // The list can load or reload while the panel is open, and its projects and
  // cadences change with it.
  @override
  void initState() {
    super.initState();
    widget.model.changes.addListener(_onModelChanged);
  }

  @override
  void dispose() {
    widget.model.changes.removeListener(_onModelChanged);
    super.dispose();
  }

  void _onModelChanged() {
    if (mounted) setState(() {});
  }

  void _selectStatus(String value) {
    HapticFeedback.lightImpact();
    widget.model.setFilter(value);
  }

  void _selectProject(String? id) {
    HapticFeedback.lightImpact();
    widget.model.setProjectFilter(id);
  }

  void _selectSchedule(ScheduleFilter value) {
    HapticFeedback.lightImpact();
    widget.model.setScheduleFilter(value);
  }

  void _pickSort(AutomationSortField field) {
    HapticFeedback.lightImpact();
    widget.model.pickSort(field);
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final m = widget.model;
    Widget statusRow(String value, IconData icon, String label) =>
        FilterOptionRow(
          label: label,
          isSelected: m.filter == value,
          onTap: () => _selectStatus(value),
          leading: Icon(icon, size: 16.0, color: theme.secondaryText),
        );
    Widget scheduleRow(ScheduleFilter value, String label, {Widget? leading}) =>
        FilterOptionRow(
          label: label,
          isSelected: m.scheduleFilter == value,
          onTap: () => _selectSchedule(value),
          leading: leading,
        );
    Widget sortRow(AutomationSortField field, String label) {
      final picked = m.sort.field == field;
      return FilterOptionRow(
        label: label,
        isSelected: picked,
        onTap: () => _pickSort(field),
        trailing: picked && field != AutomationSortField.manual
            ? Icon(
                m.sort.descending
                    ? Icons.arrow_downward_rounded
                    : Icons.arrow_upward_rounded,
                size: 16.0,
                color: theme.secondaryText,
                semanticLabel: m.sort.descending
                    ? l10n.automationsSortDescending
                    : l10n.automationsSortAscending,
              )
            : null,
      );
    }

    return FilterPanelCard(
      children: [
        FilterPanelSection(
          title: l10n.filterProject,
          children: projectFilterOptions(
            l10n: l10n,
            projects: m.projects,
            selected: m.projectFilter,
            onSelect: _selectProject,
          ),
        ),
        const FilterPanelDivider(),
        FilterPanelSection(
          title: l10n.filterStatus,
          children: [
            statusRow('all', Icons.all_inclusive_rounded,
                l10n.automationsFilterAll),
            statusRow('active', Icons.circle_outlined,
                l10n.automationsFilterActive),
            statusRow('paused', Icons.pause_circle_outline_rounded,
                l10n.automationsFilterPaused),
            statusRow('completed', Icons.check_circle_outline_rounded,
                l10n.automationsFilterCompleted),
          ],
        ),
        const FilterPanelDivider(),
        FilterPanelSection(
          title: l10n.automationsFilterSchedule,
          children: [
            scheduleRow(ScheduleFilter.all, l10n.automationsFilterAll),
            scheduleRow(ScheduleFilter.once, l10n.automationsRepeatOnce),
            scheduleRow(
                ScheduleFilter.recurring, l10n.automationsSummaryRecurring),
            for (final option in m.recurringFilterOptions)
              scheduleRow(option, automationRepeatLabel(l10n, option.name),
                  leading: const SizedBox(width: 9.0)),
          ],
        ),
        const FilterPanelDivider(),
        FilterPanelSection(
          title: l10n.automationsSort,
          children: [
            sortRow(AutomationSortField.manual, l10n.automationsSortManual),
            sortRow(AutomationSortField.nextRun, l10n.automationsSortNextRun),
            sortRow(AutomationSortField.createdDate,
                l10n.automationsSortCreatedDate),
            const SizedBox(height: 8.0),
          ],
        ),
      ],
    );
  }
}
