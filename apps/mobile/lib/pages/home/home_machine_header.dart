import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/motion.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// The header above one machine's sessions in the Home Machines view: a
/// server mark, the machine's name, an "offline" tag only when it is offline
/// (online is the normal case and needs none), and a chevron that turns as the
/// machine's sessions fold, on a tinted, outlined band. The groups under it
/// look as they do without it. "Shared with me" uses the same band with its
/// own [icon].
class HomeMachineHeader extends StatelessWidget {
  const HomeMachineHeader({
    super.key,
    required this.label,
    required this.offline,
    required this.collapsed,
    required this.onTap,
    this.icon = Icons.dns_outlined,
  });

  final String label;
  final bool offline;
  final bool collapsed;
  final VoidCallback onTap;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    // A tinted band with a hairline border sets the machine apart from the
    // project headers and the session cards (solid, borderless) under it.
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        margin: const EdgeInsets.only(top: 8.0, bottom: 8.0),
        padding: const EdgeInsets.fromLTRB(12.0, 10.0, 8.0, 10.0),
        decoration: BoxDecoration(
          color: theme.primaryText.withValues(alpha: 0.04),
          borderRadius: BorderRadius.circular(14.0),
          border: Border.all(color: theme.alternate, width: 1.0),
        ),
        child: Row(children: [
          Icon(icon, color: theme.primaryText, size: 18.0),
          const SizedBox(width: 8.0),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: theme.titleMedium.override(
                font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w600),
                fontSize: 17.0,
                fontWeight: FontWeight.w600,
                color: theme.primaryText,
              ),
            ),
          ),
          if (offline) ...[
            const SizedBox(width: 6.0),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 5.0, vertical: 1.0),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(4.0),
                border: Border.all(color: theme.alternate, width: 1.0),
              ),
              child: Text(
                AppLocalizations.of(context).homeMachineOffline,
                style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 11.0, color: theme.secondaryText),
              ),
            ),
          ],
          const SizedBox(width: 4.0),
          AnimatedRotation(
            turns: collapsed ? -0.25 : 0.0,
            duration: Motion.chevron,
            curve: Curves.easeInOut,
            child: Icon(Icons.expand_more_rounded, color: theme.secondaryText, size: 20.0),
          ),
        ]),
      ),
    );
  }
}
