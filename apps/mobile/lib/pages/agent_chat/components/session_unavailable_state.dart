import 'package:flutter/material.dart';

import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// Shown in place of the transcript when the API answers 404 for the session:
/// it was deleted or is no longer shared with this person. Styled like the
/// empty-chat state rather than the error state, and without Retry, because
/// retrying cannot bring it back.
class SessionUnavailableState extends StatelessWidget {
  const SessionUnavailableState({super.key});

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32.0),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.chat_bubble_outline_rounded, size: 48.0, color: theme.secondaryText),
            const SizedBox(height: 16.0),
            Text(
              l10n.agentChatSessionUnavailableTitle,
              style: theme.titleMedium.override(color: theme.primaryText, fontSize: 16.0, fontWeight: FontWeight.w500),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8.0),
            Text(
              l10n.agentChatSessionUnavailableBody,
              style: theme.bodyMedium.override(color: theme.secondaryText, fontSize: 14.0),
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    );
  }
}
