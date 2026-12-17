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

/// Home's line with the plan limits the user ticked, across every online
/// machine. Nothing until one of them has data, and nothing, with nothing
/// fetched, when switched off in the settings.
class HomeUsageLine extends StatelessWidget {
  const HomeUsageLine({super.key, this.source});

  /// Null for the app's own.
  final GlobalUsageSource? source;

  @override
  Widget build(BuildContext context) {
    final prefs = context.watch<FFAppState>().userPreferences;
    if (!prefs.usageOnHome) return const SizedBox.shrink();
    return UsageReader(
      source: source,
      builder: (context, usage) {
        final line = usageLine(usage.groups, homeWindowKeys(prefs.usageHomeWindows, usage.groups));
        if (line.isEmpty) return const SizedBox.shrink();
        final l10n = AppLocalizations.of(context);
        return Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12.0),
          child: Semantics(
            button: true,
            label: '${l10n.usageTitle}: ${line.map((item) => _described(l10n, item, prefs.usageShowLeft)).join('; ')}',
            excludeSemantics: true,
            child: InkWell(
              borderRadius: BorderRadius.circular(10.0),
              onTap: () {
                HapticFeedback.lightImpact();
                usage.refresh();
                showUsageSheet(context, source: source);
              },
              child: Container(
                width: double.infinity,
                constraints: const BoxConstraints(minHeight: 40.0),
                alignment: AlignmentDirectional.centerStart,
                padding: const EdgeInsets.symmetric(horizontal: 4.0, vertical: 8.0),
                child: Wrap(
                  spacing: 16.0,
                  runSpacing: 8.0,
                  children: [for (final item in line) _ProviderUsage(item: item, showLeft: prefs.usageShowLeft)],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

String _described(AppLocalizations l10n, UsageLineItem item, bool showLeft) =>
    '${usageProviderLabel(item.provider)} ${item.windows.map((w) => '${w.label} ${usagePercentText(l10n, w.usedPct, left: showLeft)}').join(', ')}';

class _ProviderUsage extends StatelessWidget {
  const _ProviderUsage({required this.item, required this.showLeft});

  final UsageLineItem item;
  final bool showLeft;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Wrap(
      spacing: 8.0,
      runSpacing: 6.0,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        AgentTypeIconWidget(agentTypeName: item.provider, size: 14.0),
        for (final window in item.windows)
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              CustomPaint(
                size: const Size.square(13.0),
                painter: UsageRingPainter(
                  pct: usagePercent(window.usedPct, left: showLeft).toDouble(),
                  color: theme.secondaryText,
                  trackColor: theme.secondaryText.withValues(alpha: 0.2),
                ),
              ),
              const SizedBox(width: 5.0),
              Text('${usagePercent(window.usedPct, left: showLeft)}%', style: usageTextStyle(context, size: 13.0, color: theme.secondaryText)),
              const SizedBox(width: 4.0),
              Flexible(
                child: Text(
                  shortWindowLabel(window.label),
                  style: usageTextStyle(context, size: 13.0, color: theme.secondaryText.withValues(alpha: 0.6)),
                ),
              ),
            ],
          ),
      ],
    );
  }
}
