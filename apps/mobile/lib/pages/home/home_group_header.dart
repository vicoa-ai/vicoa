import 'package:flutter/material.dart';

import '/components/motion.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import 'home_model.dart' show localizedFilterLabel;
import 'project_group_icon.dart';
import 'project_groups.dart';

/// The tappable header above each Home group: a project group leads with its
/// icon (see [ProjectGroupIcon]), then the title and a chevron that turns as
/// the group collapses. An empty project's row has nothing to collapse, so it
/// has no chevron (its tap starts a session). [large] is the Project/Status
/// size. [leading] and [title], when given, replace the project icon and the
/// group's own label (a "Shared with me" group of one owner's sessions leads
/// with that person's picture and name).
class HomeGroupHeader extends StatelessWidget {
  const HomeGroupHeader({
    super.key,
    required this.group,
    required this.collapsed,
    required this.large,
    required this.onTap,
    this.leading,
    this.title,
  });

  final SessionGroup group;
  final bool collapsed;
  final bool large;
  final VoidCallback onTap;
  final Widget? leading;
  final String? title;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    // A project's name is shown as is; the fixed group names (time, status,
    // Pinned, No project) are translated.
    final title = this.title ??
        (group.isProject && !group.isNoProject ? group.label : localizedFilterLabel(group.label));
    final leading = this.leading ??
        (group.isProject ? ProjectGroupIcon(group: group, open: !collapsed && !group.isEmptyProject) : null);

    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(6.0, 6.0, 0.0, 8.0),
        child: Row(
          children: [
            if (leading != null) ...[
              leading,
              const SizedBox(width: 8.0),
            ],
            Flexible(
              child: Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: theme.titleMedium.override(
                  fontSize: large ? 17.0 : 16.0,
                  color: theme.secondaryText,
                ),
              ),
            ),
            if (!group.isEmptyProject) ...[
              const SizedBox(width: 4.0),
              AnimatedRotation(
                turns: collapsed ? -0.25 : 0.0,
                duration: Motion.chevron,
                curve: Curves.easeInOut,
                child: Icon(
                  Icons.expand_more_rounded,
                  color: theme.secondaryText,
                  size: large ? 20.0 : 18.0,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
