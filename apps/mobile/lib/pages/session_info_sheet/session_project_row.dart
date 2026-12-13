import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/app_state.dart';
import '/constants/welcome_demo_session.dart';
import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/tasks/task_glyphs.dart';
import '/pages/tasks/task_pickers.dart';

const _roleRank = {'viewer': 1, 'commenter': 2, 'editor': 3, 'admin': 4, 'owner': 5};

/// Projects in your own list (yours, your team's, shared ones you follow), not
/// archived, `editor` or above with the sessions area (the backend's floor for
/// a move). Same rule as the web's `fileableProjects`: keep the two in step.
List<Map<String, dynamic>> fileableProjects(Iterable<dynamic> projects) {
  return [
    for (final p in projects)
      if (p is Map &&
          p['is_archived'] != true &&
          (p['followed'] is bool ? p['followed'] as bool : p['owner'] == null) &&
          (_roleRank[p['role'] ?? 'viewer'] ?? 0) >= _roleRank['editor']! &&
          p['scopes'] is List &&
          (p['scopes'] as List).contains('sessions'))
        Map<String, dynamic>.from(p),
  ];
}

/// The details carry `is_owner`; a row opened from Home's "Shared with me"
/// doesn't until they load, but carries its `owner`, which only someone else's
/// session has. Neither (an older backend) reads as the owner, as it always did.
bool isOwnSession(dynamic instance) {
  if (instance is! Map) return true;
  final flag = instance['is_owner'];
  if (flag is bool) return flag;
  return instance['owner'] is! Map;
}

bool canMoveSessionToProject(String instanceId, dynamic instance, Iterable<dynamic> projects) {
  return !isWelcomeDemoInstance(instanceId) && isOwnSession(instance) && fileableProjects(projects).isNotEmpty;
}

/// Home shows this stored list until its refetch lands.
void patchCachedInstance(String instanceId, Map<String, dynamic> patch) {
  final appState = FFAppState();
  final cached = appState.cachedAgentInstances;
  final index = cached.indexWhere((i) => i is Map && i['id']?.toString() == instanceId);
  if (index == -1) return;
  appState.cachedAgentInstances = List<dynamic>.from(cached)
    ..[index] = {...Map<String, dynamic>.from(cached[index] as Map), ...patch};
}

/// [move] answers whether the move was saved; the row shows the new project
/// only then.
class SessionProjectRow extends StatefulWidget {
  const SessionProjectRow({
    super.key,
    required this.projects,
    required this.currentProjectId,
    required this.move,
    required this.showMessage,
    this.onMoved,
  });

  /// Every project the user can see, archived ones included, to name the
  /// current one; the picker offers only [fileableProjects] of them.
  final List<dynamic> projects;
  final String? currentProjectId;
  final Future<bool> Function(String? projectId) move;
  final Future<void> Function(String message) showMessage;
  final ValueChanged<String?>? onMoved;

  @override
  State<SessionProjectRow> createState() => _SessionProjectRowState();
}

class _SessionProjectRowState extends State<SessionProjectRow> {
  final _anchorKey = GlobalKey();
  late String? _projectId = widget.currentProjectId;
  bool _saving = false;

  @override
  void didUpdateWidget(SessionProjectRow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.currentProjectId != oldWidget.currentProjectId) {
      _projectId = widget.currentProjectId;
    }
  }

  Map? get _project {
    for (final p in widget.projects) {
      if (p is Map && tutils.projectId(p) == _projectId) return p;
    }
    return null;
  }

  Future<void> _pick() async {
    if (_saving) return;
    HapticFeedback.lightImpact();
    final l10n = AppLocalizations.of(context);
    // The picker answers null when dismissed, so No project goes in as ''.
    final picked = await showAnchoredSingleSelect<String>(
      context: context,
      anchorKey: _anchorKey,
      selected: _projectId ?? '',
      width: 260.0,
      options: [
        for (final p in fileableProjects(widget.projects))
          PickerOption(
            value: tutils.projectId(p),
            leading: TaskProjectIcon(project: p, size: 16.0),
            label: tutils.projectName(p),
          ),
        PickerOption(
          value: '',
          leading: const TaskProjectIcon(project: null, size: 16.0),
          label: l10n.tasksNoProject,
        ),
      ],
    );
    if (picked == null || !mounted) return;
    final target = picked.isEmpty ? null : picked;
    if (target == _projectId) return;

    setState(() => _saving = true);
    final saved = await widget.move(target);
    if (!mounted) return;
    setState(() {
      _saving = false;
      if (saved) _projectId = target;
    });
    if (saved) {
      widget.onMoved?.call(target);
    } else {
      await widget.showMessage(l10n.sessionInfoMoveFailed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final project = _project;
    final name = project != null
        ? tutils.projectName(project)
        : _projectId == null
            ? l10n.tasksNoProject
            : l10n.sessionInfoUnknownProject;
    return Material(
      key: _anchorKey,
      color: Colors.transparent,
      child: InkWell(
        onTap: _pick,
        child: Container(
          width: double.infinity,
          padding: const EdgeInsetsDirectional.fromSTEB(16.0, 12.0, 16.0, 12.0),
          child: Row(
            children: [
              SizedBox(
                width: 20.0,
                height: 20.0,
                child: Center(child: TaskProjectIcon(project: project, size: 18.0)),
              ),
              const SizedBox(width: 14.0),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      l10n.sessionInfoProject,
                      style: theme.labelSmall.override(
                        font: GoogleFonts.sourceSans3(),
                        color: theme.secondaryText,
                        fontSize: 13.0,
                        letterSpacing: 0.0,
                      ),
                    ),
                    const SizedBox(height: 2.0),
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.bodyMedium.override(
                        font: GoogleFonts.sourceSans3(),
                        color: theme.primaryText,
                        fontSize: 16.0,
                        letterSpacing: 0.0,
                      ),
                    ),
                  ],
                ),
              ),
              if (_saving)
                SizedBox(
                  width: 18.0,
                  height: 18.0,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.0,
                    valueColor: AlwaysStoppedAnimation<Color>(theme.primary),
                  ),
                )
              else
                Icon(Icons.unfold_more_rounded, color: theme.secondaryText, size: 20.0),
            ],
          ),
        ),
      ),
    );
  }
}
