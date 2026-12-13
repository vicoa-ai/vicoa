import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/custom_code/utils/task_relation.dart';
import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/common/filter_panel.dart';
import 'tasks_model.dart';

/// Anchored filter/display dropdown for the Tasks page (chrome shared with the
/// Automations page, see `filter_panel.dart`). "Project" is single-select;
/// "Relation to me" and "Labels" are multi-select, OR within a section and AND
/// across sections; "Display" toggles which chips the cards show.
Future<void> showTaskFilterPanel({
  required BuildContext context,
  required TasksModel model,
  required VoidCallback onStateChanged,
  required GlobalKey anchorKey,
}) {
  return showAnchoredFilterPanel(
    context: context,
    anchorKey: anchorKey,
    builder: (_) =>
        TaskFilterPanel(model: model, onStateChanged: onStateChanged),
  );
}

class TaskFilterPanel extends StatefulWidget {
  const TaskFilterPanel({
    super.key,
    required this.model,
    required this.onStateChanged,
  });

  final TasksModel model;
  final VoidCallback onStateChanged;

  @override
  State<TaskFilterPanel> createState() => _TaskFilterPanelState();
}

class _TaskFilterPanelState extends State<TaskFilterPanel> {
  void _selectProject(String? id) {
    HapticFeedback.lightImpact();
    setState(() => widget.model.setProjectFilter(id));
    widget.onStateChanged();
  }

  void _toggleRelation(String relation) {
    HapticFeedback.lightImpact();
    setState(() => widget.model.toggleRelation(relation));
    widget.onStateChanged();
  }

  void _toggleLabel(String id) {
    HapticFeedback.lightImpact();
    setState(() => widget.model.toggleLabel(id));
    widget.onStateChanged();
  }

  void _toggleDisplay({bool? status, bool? priority, bool? project, bool? labels}) {
    HapticFeedback.lightImpact();
    setState(() => widget.model.setDisplay(
        status: status, priority: priority, project: project, labels: labels));
    widget.onStateChanged();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = FlutterFlowTheme.of(context);
    final m = widget.model;
    final labelOptions = m.labelOptions;
    final pickedLabels = m.activeLabelFilter;

    return FilterPanelCard(
      children: [
        FilterPanelSection(
          title: l10n.tasksPropProject,
          children: projectFilterOptions(
            l10n: l10n,
            projects: m.projects,
            selected: m.projectFilter,
            onSelect: _selectProject,
          ),
        ),
        const FilterPanelDivider(),
        FilterPanelSection(
          title: l10n.tasksRelationToMe,
          children: [
            for (final relation in kTaskRelations)
              FilterOptionRow(
                label: relation == kTaskRelationAssigned ? l10n.tasksRelationAssigned : l10n.tasksRelationWaiting,
                isSelected: m.relationFilter.contains(relation),
                onTap: () => _toggleRelation(relation),
              ),
          ],
        ),
        const FilterPanelDivider(),
        FilterPanelSection(
          title: l10n.tasksLabelsButton,
          children: [
            for (final label in labelOptions)
              FilterOptionRow(
                label: tutils.labelName(label),
                isSelected: pickedLabels.contains(tutils.labelId(label)),
                onTap: () => _toggleLabel(tutils.labelId(label)),
                leading: Container(
                  width: 10.0,
                  height: 10.0,
                  decoration: BoxDecoration(
                    color: tutils.hexToColor(tutils.labelColorHex(label)),
                    shape: BoxShape.circle,
                  ),
                ),
              ),
            if (labelOptions.isEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(41.0, 4.0, 16.0, 12.0),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    l10n.tasksNoLabelsYet,
                    style: theme.bodyMedium.override(
                      font: GoogleFonts.sourceSans3(),
                      color: theme.secondaryText,
                      fontSize: 14.0,
                      letterSpacing: 0.0,
                    ),
                  ),
                ),
              ),
          ],
        ),
        const FilterPanelDivider(),
        FilterPanelSection(
          title: l10n.tasksDisplay,
          children: [
            FilterOptionRow(
              label: l10n.tasksPropStatus,
              isSelected: m.showStatus,
              onTap: () => _toggleDisplay(status: !m.showStatus),
            ),
            FilterOptionRow(
              label: l10n.tasksPropPriority,
              isSelected: m.showPriority,
              onTap: () => _toggleDisplay(priority: !m.showPriority),
            ),
            FilterOptionRow(
              label: l10n.tasksPropProject,
              isSelected: m.showProject,
              onTap: () => _toggleDisplay(project: !m.showProject),
            ),
            FilterOptionRow(
              label: l10n.tasksLabelsButton,
              isSelected: m.showLabels,
              onTap: () => _toggleDisplay(labels: !m.showLabels),
            ),
            const SizedBox(height: 8.0),
          ],
        ),
      ],
    );
  }
}
