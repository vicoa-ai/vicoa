import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// The line naming a machine above its sessions in the Home Machines view: a
/// computer mark, the machine's name, and an "offline" tag only when it is
/// offline (online is the normal case and needs none). It only labels; the
/// groups under it look as they do without it.
class HomeMachineHeader extends StatelessWidget {
  const HomeMachineHeader({
    super.key,
    required this.label,
    required this.offline,
  });

  final String label;
  final bool offline;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final muted = theme.secondaryText;
    return Padding(
      padding: const EdgeInsets.fromLTRB(6.0, 14.0, 0.0, 2.0),
      child: Row(children: [
        Icon(Icons.computer_outlined, color: muted, size: 15.0),
        const SizedBox(width: 6.0),
        Flexible(
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.bodySmall.override(
              font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w600),
              fontSize: 13.0,
              fontWeight: FontWeight.w600,
              color: muted,
            ),
          ),
        ),
        if (offline) ...[
          const SizedBox(width: 6.0),
          Text(
            AppLocalizations.of(context).homeMachineOffline,
            style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 12.0, color: muted.withValues(alpha: 0.6)),
          ),
        ],
      ]),
    );
  }
}
