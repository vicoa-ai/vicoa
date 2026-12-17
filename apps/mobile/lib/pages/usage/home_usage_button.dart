import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '/app_state.dart';
import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/agent_chat/components/chat_usage_indicator.dart';
import 'global_usage.dart';
import 'global_usage_source.dart';
import 'usage_cards.dart';
import 'usage_reader.dart';
import 'usage_sheet.dart';

/// Home's header ring for the one limit chosen in the Agent Usage settings.
class HomeUsageButton extends StatelessWidget {
  const HomeUsageButton({super.key, this.source});

  final GlobalUsageSource? source;

  // Stored so the icon keeps naming this limit when its machine goes offline.
  void _storeDefault(String key) => WidgetsBinding.instance
      .addPostFrameCallback((_) => FFAppState().update(() => FFAppState().updateUserPreferences((p) => p..usageHomeWindow ??= key)));

  @override
  Widget build(BuildContext context) {
    final prefs = context.watch<FFAppState>().userPreferences;
    if (!prefs.usageOnHome) return const SizedBox.shrink();
    return UsageReader(
      source: source,
      builder: (context, usage) {
        var key = prefs.usageHomeWindow;
        if (key == null) {
          key = defaultHomeWindow(usage.groups, settled: usage.settled);
          if (key == null) return const SizedBox.shrink();
          _storeDefault(key);
        }
        return _UsageRing(
          provider: usageKeyProvider(key),
          window: usageWindowFor(usage.groups, key),
          showLeft: prefs.usageShowLeft,
          onTap: () {
            HapticFeedback.lightImpact();
            usage.refresh();
            showUsageSheet(context, source: source);
          },
        );
      },
    );
  }
}

class _UsageRing extends StatelessWidget {
  const _UsageRing({required this.provider, required this.window, required this.showLeft, required this.onTap});

  final String provider;
  final UsageWindow? window;
  final bool showLeft;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final window = this.window;
    final runningOut = window != null && usageRunningOut(window.usedPct);
    final color = runningOut ? theme.error : theme.primaryText;
    return Semantics(
      button: true,
      label: [
        '${l10n.usageTitle}: ${usageProviderLabel(provider)}',
        if (window != null) '${window.label} ${usagePercentText(l10n, window.usedPct, left: showLeft)}',
      ].join(' '),
      onTap: onTap,
      excludeSemantics: true,
      child: InkWell(
        borderRadius: BorderRadius.circular(10.0),
        onTap: onTap,
        child: SizedBox.square(
          dimension: 40.0,
          child: Center(
            child: CustomPaint(
              painter: UsageRingPainter(
                pct: window == null ? null : usagePercent(window.usedPct, left: showLeft).toDouble(),
                color: color,
                // Tinted too: with "what's left" on, a spent limit draws no arc.
                trackColor: color.withValues(alpha: runningOut ? 0.35 : 0.18),
              ),
              child: SizedBox.square(
                dimension: 26.0,
                child: Center(child: AgentTypeIconWidget(agentTypeName: provider, size: 13.0, muted: window == null)),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
