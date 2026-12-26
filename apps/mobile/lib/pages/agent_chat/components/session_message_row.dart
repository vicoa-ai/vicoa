import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/custom_code/utils/session_messages.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// Follows the session's title: "Fix login finished its turn".
String _words(AppLocalizations l10n, SessionEvent event) => switch (event) {
      SessionEvent.turnEnded => l10n.sessionEventTurnEnded,
      SessionEvent.asks => l10n.sessionEventAsks,
      SessionEvent.interrupted => l10n.sessionEventInterrupted,
      SessionEvent.rateLimited => l10n.sessionEventRateLimited,
      SessionEvent.limitOver => l10n.sessionEventLimitOver,
      SessionEvent.failed => l10n.sessionEventFailed,
      SessionEvent.killed => l10n.sessionEventKilled,
      SessionEvent.offline => l10n.sessionEventOffline,
      SessionEvent.agentStopped => l10n.sessionEventAgentStopped,
      SessionEvent.recovered => l10n.sessionEventRecovered,
    };

/// Null when the words say it all.
String? _showBodyLabel(AppLocalizations l10n, SessionEvent event) => switch (event) {
      SessionEvent.turnEnded || SessionEvent.rateLimited => l10n.sessionEventShowReply,
      SessionEvent.asks => l10n.sessionEventShowQuestion,
      SessionEvent.failed => l10n.sessionEventShowReason,
      _ => null,
    };

Color _dot(FlutterFlowTheme theme, SessionEvent event) => switch (event) {
      SessionEvent.asks || SessionEvent.rateLimited || SessionEvent.limitOver || SessionEvent.offline || SessionEvent.agentStopped => theme.warning,
      SessionEvent.failed || SessionEvent.killed => theme.error,
      SessionEvent.recovered => theme.success,
      SessionEvent.turnEnded || SessionEvent.interrupted => theme.secondaryText.withValues(alpha: 0.5),
    };

class SessionMessageRow extends StatelessWidget {
  const SessionMessageRow({super.key, required this.message, required this.time, required this.body, required this.onOpenSender, this.onBeforeToggle});

  final SessionMessage message;
  final String time;

  final WidgetBuilder body;
  final VoidCallback onOpenSender;

  /// Called immediately before expand/collapse, so the host can pin the scroll
  /// position.
  final VoidCallback? onBeforeToggle;

  @override
  Widget build(BuildContext context) {
    final event = message.event;
    if (event != null) return _SessionEventLine(message: message, event: event, body: body, onOpenSender: onOpenSender, onBeforeToggle: onBeforeToggle);
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    return ClipRRect(
      borderRadius: BorderRadius.circular(8.0),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsetsDirectional.fromSTEB(14.0, 10.0, 14.0, 12.0),
        decoration: BoxDecoration(
          color: sessionMessageSurface(context),
          border: BorderDirectional(start: BorderSide(color: theme.primary.withValues(alpha: 0.5), width: 3.0)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.chat_bubble_outline_rounded, size: 14.0, color: theme.secondaryText),
                const SizedBox(width: 6.0),
                Expanded(child: _SenderTitle(message: message, label: message.isAnswer ? l10n.sessionMessageAnswerFrom : l10n.sessionMessageFrom, onOpen: onOpenSender)),
                const SizedBox(width: 8.0),
                Text(time, style: _small(theme).copyWith(fontSize: 12.0)),
              ],
            ),
            const SizedBox(height: 8.0),
            body(context),
          ],
        ),
      ),
    );
  }
}

/// The card's background, solid so a folded body can fade into it.
Color sessionMessageSurface(BuildContext context) {
  final theme = FlutterFlowTheme.of(context);
  final light = Theme.of(context).brightness == Brightness.light;
  return Color.alphaBlend(theme.secondaryText.withValues(alpha: light ? 0.06 : 0.1), theme.secondaryBackground);
}

TextStyle _small(FlutterFlowTheme theme) => theme.bodySmall.override(font: GoogleFonts.sourceSans3(), color: theme.secondaryText, fontSize: 14.0, letterSpacing: 0.0);

class _SenderTitle extends StatelessWidget {
  const _SenderTitle({required this.message, this.label, required this.onOpen});

  final SessionMessage message;
  final String? label;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onOpen,
      child: Text.rich(
        TextSpan(
          children: [
            if (label != null) TextSpan(text: '$label '),
            TextSpan(
              text: message.title ?? AppLocalizations.of(context).sessionMessageUnnamedSender,
              style: TextStyle(color: theme.primaryText, fontWeight: FontWeight.w600),
            ),
          ],
        ),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: _small(theme),
      ),
    );
  }
}

class _SessionEventLine extends StatefulWidget {
  const _SessionEventLine({required this.message, required this.event, required this.body, required this.onOpenSender, this.onBeforeToggle});

  final SessionMessage message;
  final SessionEvent event;
  final WidgetBuilder body;
  final VoidCallback onOpenSender;
  final VoidCallback? onBeforeToggle;

  @override
  State<_SessionEventLine> createState() => _SessionEventLineState();
}

class _SessionEventLineState extends State<_SessionEventLine> {
  bool _open = false;

  void _toggle() {
    widget.onBeforeToggle?.call();
    setState(() => _open = !_open);
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final showBodyLabel = _showBodyLabel(l10n, widget.event);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 7.0,
              height: 7.0,
              margin: const EdgeInsets.only(top: 7.0),
              decoration: BoxDecoration(color: _dot(theme, widget.event), shape: BoxShape.circle),
            ),
            const SizedBox(width: 8.0),
            Expanded(
              child: Wrap(
                spacing: 4.0,
                children: [
                  _SenderTitle(message: widget.message, onOpen: widget.onOpenSender),
                  Text(_words(l10n, widget.event), style: _small(theme)),
                ],
              ),
            ),
            if (showBodyLabel != null)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _toggle,
                child: Padding(
                  padding: const EdgeInsetsDirectional.only(start: 8.0),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(_open ? Icons.keyboard_arrow_down_rounded : Icons.keyboard_arrow_right_rounded, size: 16.0, color: theme.secondaryText.withValues(alpha: 0.7)),
                      Text(showBodyLabel, style: _small(theme).copyWith(fontSize: 13.0, color: theme.secondaryText.withValues(alpha: 0.7))),
                    ],
                  ),
                ),
              ),
          ],
        ),
        if (showBodyLabel != null && _open)
          Container(
            width: double.infinity,
            margin: const EdgeInsetsDirectional.only(start: 2.0, top: 8.0),
            padding: const EdgeInsetsDirectional.only(start: 13.0),
            decoration: BoxDecoration(border: BorderDirectional(start: BorderSide(color: theme.alternate, width: 2.0))),
            child: widget.body(context),
          ),
      ],
    );
  }
}
