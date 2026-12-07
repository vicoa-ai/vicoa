import 'package:flutter/material.dart';

import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// The chat page's composer, or, for someone who may only read the session
/// (shared with them without write access), a line saying so in its place:
/// sending is for the session's owner and editors, as on web.
class ChatComposerSlot extends StatelessWidget {
  const ChatComposerSlot({super.key, required this.canPrompt, required this.composer});

  /// `AgentChatModel.canPrompt`.
  final bool canPrompt;
  final WidgetBuilder composer;

  @override
  Widget build(BuildContext context) => canPrompt ? composer(context) : const ReadOnlyComposerNotice();
}

class ReadOnlyComposerNotice extends StatelessWidget {
  const ReadOnlyComposerNotice({super.key});

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(24.0, 12.0, 24.0, 4.0),
      child: Text(
        AppLocalizations.of(context).agentChatReadOnly,
        textAlign: TextAlign.center,
        style: theme.bodySmall.override(fontSize: 13.0, color: theme.secondaryText),
      ),
    );
  }
}
