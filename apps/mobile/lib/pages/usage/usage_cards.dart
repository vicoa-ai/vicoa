import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/agent_chat/components/chat_usage_indicator.dart';
import 'global_usage.dart';
import 'global_usage_source.dart';

TextStyle usageTextStyle(BuildContext context, {double size = 14.0, Color? color, FontWeight? weight}) {
  final theme = FlutterFlowTheme.of(context);
  return theme.bodyMedium.override(
    font: GoogleFonts.sourceSans3(fontWeight: weight),
    color: color ?? theme.primaryText,
    fontSize: size,
    letterSpacing: 0.0,
    fontWeight: weight,
  );
}

String usagePercentText(AppLocalizations l10n, double usedPct, {required bool left}) {
  final pct = usagePercent(usedPct, left: left);
  return left ? l10n.usagePercentLeft(pct) : l10n.usagePercentUsed(pct);
}

/// Ticking windows for Home's line.
class HomeWindowChoice {
  const HomeWindowChoice({required this.keys, required this.onToggle});

  /// The windows on the line, as [usageWindowKey]s.
  final Set<String> keys;
  final ValueChanged<String> onToggle;
}

/// Every provider's accounts, one entry each, for the caller to lay out.
List<Widget> usageAccountCards(List<ProviderUsageGroup> groups, {required bool showLeft, HomeWindowChoice? choice}) => [
      for (final group in groups)
        for (final account in group.accounts)
          UsageAccountCard(
            key: ValueKey('${group.provider}:${account.machineIds.join(',')}'),
            provider: group.provider,
            account: account,
            // Machines say which account is which only when there are several.
            showMachines: group.accounts.length > 1,
            showLeft: showLeft,
            choice: choice,
          ),
    ];

class UsageAccountCard extends StatelessWidget {
  const UsageAccountCard({
    super.key,
    required this.provider,
    required this.account,
    required this.showMachines,
    required this.showLeft,
    this.choice,
  });

  final String provider;
  final UsageAccount account;
  final bool showMachines;
  final bool showLeft;
  final HomeWindowChoice? choice;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final choice = this.choice;
    final plan = account.info.plan;
    final detail = [
      if (account.info.label case final label?) label,
      if (showMachines) account.machineNames.join(', '),
    ].join(' · ');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 8.0,
          runSpacing: 4.0,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            AgentTypeIconWidget(agentTypeName: provider, size: 16.0),
            Text(usageProviderLabel(provider), style: usageTextStyle(context, size: 15.0, weight: FontWeight.w600)),
            if (plan != null)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6.0, vertical: 1.0),
                decoration: BoxDecoration(
                  color: theme.secondaryText.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(4.0),
                ),
                child: Text(plan, style: usageTextStyle(context, size: 12.0, color: theme.secondaryText)),
              ),
          ],
        ),
        if (detail.isNotEmpty) ...[
          const SizedBox(height: 2.0),
          Text(detail, style: usageTextStyle(context, size: 12.0, color: theme.secondaryText)),
        ],
        for (final window in account.windows) ...[
          const SizedBox(height: 12.0),
          _WindowRow(
            window: window,
            showLeft: showLeft,
            ticked: choice?.keys.contains(usageWindowKey(provider, window.id)),
            onToggle: choice == null ? null : () => choice.onToggle(usageWindowKey(provider, window.id)),
          ),
        ],
      ],
    );
  }
}

/// [ticked] null draws no checkbox.
class _WindowRow extends StatelessWidget {
  const _WindowRow({required this.window, required this.showLeft, this.ticked, this.onToggle});

  final UsageWindow window;
  final bool showLeft;
  final bool? ticked;
  final VoidCallback? onToggle;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final ticked = this.ticked;
    final reset = formatUsageReset(context, window.resetsAt);
    final row = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (ticked != null) ...[
          SizedBox(
            width: 24.0,
            height: 24.0,
            child: Checkbox(
              value: ticked,
              onChanged: (_) => onToggle?.call(),
              activeColor: theme.primary,
              side: BorderSide(color: theme.secondaryText, width: 1.5),
              materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
          ),
          const SizedBox(width: 10.0),
        ],
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(child: Text(window.label, style: usageTextStyle(context))),
                  const SizedBox(width: 8.0),
                  Text(
                    usagePercentText(AppLocalizations.of(context), window.usedPct, left: showLeft),
                    style: usageTextStyle(context, color: theme.secondaryText),
                  ),
                ],
              ),
              const SizedBox(height: 6.0),
              ClipRRect(
                borderRadius: BorderRadius.circular(3.0),
                child: LinearProgressIndicator(
                  value: usagePercent(window.usedPct, left: showLeft) / 100,
                  minHeight: 5.0,
                  backgroundColor: theme.secondaryText.withValues(alpha: 0.15),
                  valueColor: AlwaysStoppedAnimation<Color>(theme.secondaryText),
                ),
              ),
              if (reset != null) ...[
                const SizedBox(height: 4.0),
                Text(reset, style: usageTextStyle(context, size: 12.0, color: theme.secondaryText.withValues(alpha: 0.7))),
              ],
            ],
          ),
        ),
      ],
    );
    if (onToggle == null) return row;
    return MergeSemantics(child: InkWell(onTap: onToggle, borderRadius: BorderRadius.circular(8.0), child: row));
  }
}

class UsageRefreshButton extends StatelessWidget {
  const UsageRefreshButton({super.key, required this.usage});

  final GlobalUsageSource usage;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return IconButton(
      tooltip: AppLocalizations.of(context).usageRefresh,
      onPressed: usage.fetching ? null : usage.refreshNow,
      icon: usage.fetching
          ? SizedBox(
              width: 16.0,
              height: 16.0,
              child: CircularProgressIndicator(strokeWidth: 2.0, valueColor: AlwaysStoppedAnimation<Color>(theme.secondaryText)),
            )
          : Icon(Icons.refresh_rounded, size: 22.0, color: theme.secondaryText),
    );
  }
}

class UsageEmpty extends StatelessWidget {
  const UsageEmpty({super.key, required this.fetching});

  final bool fetching;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4.0, vertical: 16.0),
      child: Text(
        fetching ? l10n.usageChecking : l10n.usageEmpty,
        textAlign: TextAlign.center,
        style: usageTextStyle(context, color: FlutterFlowTheme.of(context).secondaryText),
      ),
    );
  }
}
