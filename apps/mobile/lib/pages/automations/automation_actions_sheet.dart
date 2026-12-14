import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/custom_code/utils/automation_utils.dart' as autils;
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

enum AutomationAction { run, toggle, reschedule, delete }

/// The ⋯ action sheet of an automation row.
Future<AutomationAction?> showAutomationActionsSheet({
  required BuildContext context,
  required dynamic automation,
}) {
  final theme = FlutterFlowTheme.of(context);
  final l10n = AppLocalizations.of(context);
  final enabled = autils.automationEnabled(automation);
  final completed = autils.isAutomationCompleted(automation);
  return showModalBottomSheet<AutomationAction>(
    context: context,
    backgroundColor: Colors.transparent,
    builder: (ctx) => Container(
      decoration: BoxDecoration(
        color: theme.secondaryBackground,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24.0)),
      ),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              margin: const EdgeInsets.only(top: 12.0, bottom: 8.0),
              width: 40.0,
              height: 4.0,
              decoration: BoxDecoration(
                color: theme.alternate,
                borderRadius: BorderRadius.circular(2.0),
              ),
            ),
            _actionRow(ctx, Icons.play_arrow_rounded, l10n.automationsRunNow,
                AutomationAction.run),
            if (completed)
              _actionRow(ctx, Icons.edit_calendar_rounded,
                  l10n.automationsReschedule, AutomationAction.reschedule)
            else
              _actionRow(
                ctx,
                enabled
                    ? Icons.pause_rounded
                    : Icons.play_circle_outline_rounded,
                enabled ? l10n.automationsPause : l10n.automationsResume,
                AutomationAction.toggle,
              ),
            _actionRow(ctx, Icons.delete_outline_rounded,
                l10n.automationsDelete, AutomationAction.delete,
                color: theme.error),
            const SizedBox(height: 8.0),
          ],
        ),
      ),
    ),
  );
}

Widget _actionRow(BuildContext sheetContext, IconData icon, String label,
    AutomationAction value,
    {Color? color}) {
  final theme = FlutterFlowTheme.of(sheetContext);
  return InkWell(
    onTap: () {
      HapticFeedback.lightImpact();
      Navigator.pop(sheetContext, value);
    },
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 14.0),
      child: Row(
        children: [
          Icon(icon, size: 22.0, color: color ?? theme.primaryText),
          const SizedBox(width: 14.0),
          Text(
            label,
            style: theme.bodyLarge.override(
              font: GoogleFonts.sourceSans3(),
              fontSize: 16.0,
              letterSpacing: 0.0,
              color: color ?? theme.primaryText,
            ),
          ),
        ],
      ),
    ),
  );
}
