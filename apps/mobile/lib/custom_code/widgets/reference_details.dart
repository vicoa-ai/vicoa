import 'package:flutter/material.dart';

import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// What the composer sent the agent about each `#` reference, under the
/// message: shut by default, there to check what the agent was told. The
/// web's twin is `ReferenceContext` in `components/dashboard/user-message-body.tsx`.
class ReferenceDetails extends StatefulWidget {
  const ReferenceDetails({super.key, required this.details});

  /// The block's entries, header dropped.
  final String details;

  @override
  State<ReferenceDetails> createState() => _ReferenceDetailsState();
}

class _ReferenceDetailsState extends State<ReferenceDetails> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final muted = theme.secondaryText.withValues(alpha: 0.7);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Semantics(
          button: true,
          expanded: _open,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 2.0),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  AnimatedRotation(
                    turns: _open ? 0.25 : 0.0,
                    duration: const Duration(milliseconds: 150),
                    child: Icon(Icons.chevron_right_rounded, size: 16.0, color: muted),
                  ),
                  Text(
                    AppLocalizations.of(context).agentChatReferenceDetails,
                    style: theme.bodySmall.override(color: muted, fontSize: 12.0, letterSpacing: 0.0),
                  ),
                ],
              ),
            ),
          ),
        ),
        if (_open)
          Padding(
            padding: const EdgeInsets.only(top: 4.0),
            child: SelectableText(
              widget.details,
              style: theme.bodySmall.override(color: theme.secondaryText, fontSize: 13.0, letterSpacing: 0.0, lineHeight: 1.4),
            ),
          ),
      ],
    );
  }
}
