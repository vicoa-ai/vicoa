import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/components/motion.dart';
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

/// On one line, to follow the sender's title.
String sessionMessageLine(AppLocalizations l10n, SessionMessage message) {
  final event = message.event;
  final line = firstLine(message.body);
  if (event == null) return line;
  final words = _words(l10n, event);
  return line.isEmpty ? words : '$words: $line';
}

Color _tone(FlutterFlowTheme theme, SessionEvent event) => switch (event) {
      SessionEvent.asks || SessionEvent.rateLimited || SessionEvent.offline || SessionEvent.agentStopped => theme.warning,
      SessionEvent.failed || SessionEvent.killed => theme.error,
      SessionEvent.turnEnded || SessionEvent.interrupted || SessionEvent.limitOver || SessionEvent.recovered => theme.secondaryText,
    };

TextStyle _line(FlutterFlowTheme theme) => theme.bodySmall.override(font: GoogleFonts.sourceSans3(), color: theme.secondaryText, fontSize: 15.0, letterSpacing: 0.0);

/// Behind both kinds of row, so a folded body can fade into it.
Color sessionMessageSurface(BuildContext context) => FlutterFlowTheme.of(context).secondaryBackground;

/// A message another session sent. An instruction stands where the user's own
/// messages do, since it does the same here, but only outlined, and signed. A
/// report is one line, which opens to the rest.
class SessionMessageRow extends StatelessWidget {
  const SessionMessageRow({super.key, required this.message, required this.senderAgentType, required this.expanded, required this.onToggle, required this.body, required this.onOpenSender});

  final SessionMessage message;
  final String? senderAgentType;
  final bool expanded;
  final VoidCallback onToggle;
  final WidgetBuilder body;
  final VoidCallback onOpenSender;

  @override
  Widget build(BuildContext context) {
    final icon = _SenderIcon(agentType: senderAgentType);
    final title = _SenderTitle(message: message, onOpen: onOpenSender);
    if (!message.isInstruction) return _SessionReport(message: message, icon: icon, title: title, expanded: expanded, onToggle: onToggle, body: body);
    return Padding(
      padding: const EdgeInsetsDirectional.only(start: 48.0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [Flexible(child: title), const SizedBox(width: 6.0), icon, const SizedBox(width: 6.0)],
          ),
          const SizedBox(height: 6.0),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 18.0, vertical: 14.0),
            decoration: BoxDecoration(
              border: Border.all(color: FlutterFlowTheme.of(context).alternate),
              borderRadius: BorderRadius.circular(20.0),
            ),
            child: body(context),
          ),
        ],
      ),
    );
  }
}

class _SenderIcon extends StatelessWidget {
  const _SenderIcon({required this.agentType});

  final String? agentType;

  @override
  Widget build(BuildContext context) => SizedBox(
        width: 16.0,
        child: Center(
          child: agentTypeHasLogo(agentType)
              ? AgentTypeIconWidget(agentTypeName: agentType, size: 16.0)
              : Icon(Icons.chat_bubble_outline_rounded, size: 16.0, color: FlutterFlowTheme.of(context).secondaryText),
        ),
      );
}

class _SenderTitle extends StatelessWidget {
  const _SenderTitle({required this.message, required this.onOpen});

  final SessionMessage message;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onOpen,
      child: Text(
        message.title ?? AppLocalizations.of(context).sessionMessageUnnamedSender,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: _line(theme).copyWith(color: message.isInstruction ? theme.secondaryText : theme.primaryText),
      ),
    );
  }
}

class _SessionReport extends StatefulWidget {
  const _SessionReport({required this.message, required this.icon, required this.title, required this.expanded, required this.onToggle, required this.body});

  final SessionMessage message;
  final Widget icon;
  final Widget title;
  final bool expanded;
  final VoidCallback onToggle;
  final WidgetBuilder body;

  @override
  State<_SessionReport> createState() => _SessionReportState();
}

class _SessionReportState extends State<_SessionReport> {
  bool _justOpened = false;

  @override
  void didUpdateWidget(_SessionReport old) {
    super.didUpdateWidget(old);
    if (widget.expanded != old.expanded) _justOpened = widget.expanded;
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final event = widget.message.event;
    final opens = widget.message.body.isNotEmpty;
    final expanded = opens && widget.expanded;
    final preview = expanded ? '' : firstLine(widget.message.body);
    final rest = Row(
      children: [
        Flexible(
          child: Text.rich(
            TextSpan(
              children: [
                if (event != null) TextSpan(text: _words(AppLocalizations.of(context), event), style: TextStyle(color: _tone(theme, event))),
                if (event != null && preview.isNotEmpty) TextSpan(text: ': ', style: TextStyle(color: _tone(theme, event))),
                if (preview.isNotEmpty) TextSpan(text: preview),
              ],
            ),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: _line(theme),
          ),
        ),
        if (opens)
          AnimatedRotation(
            turns: expanded ? 0.25 : 0.0,
            duration: Motion.reduced(context) ? Duration.zero : Motion.chevron,
            curve: Motion.smooth,
            child: Icon(Icons.keyboard_arrow_right_rounded, size: 18.0, color: theme.secondaryText.withValues(alpha: 0.7)),
          ),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        LayoutBuilder(
          builder: (context, constraints) => Row(
            children: [
              widget.icon,
              const SizedBox(width: 6.0),
              ConstrainedBox(constraints: BoxConstraints(maxWidth: constraints.maxWidth * 0.45), child: widget.title),
              const SizedBox(width: 6.0),
              Expanded(
                child: opens
                    ? Semantics(
                        button: true,
                        expanded: expanded,
                        child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: widget.onToggle, child: Padding(padding: const EdgeInsets.symmetric(vertical: 4.0), child: rest)),
                      )
                    : Padding(padding: const EdgeInsets.symmetric(vertical: 4.0), child: rest),
              ),
            ],
          ),
        ),
        if (expanded)
          FadeIn(
            play: _justOpened,
            child: Container(
              width: double.infinity,
              margin: const EdgeInsets.only(top: 6.0),
              padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
              decoration: BoxDecoration(
                border: Border.all(color: theme.alternate),
                borderRadius: BorderRadius.circular(10.0),
              ),
              child: widget.body(context),
            ),
          ),
      ],
    );
  }
}
