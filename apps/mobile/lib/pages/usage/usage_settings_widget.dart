import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';

import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/l10n/app_localizations.dart';
import '/pages/agent_chat/components/chat_usage_indicator.dart';
import 'global_usage.dart';
import 'global_usage_source.dart';
import 'usage_cards.dart';
import 'usage_reader.dart';

class UsageSettingsWidget extends StatelessWidget {
  const UsageSettingsWidget({super.key, this.source});

  static String routeName = 'UsageSettings';
  static String routePath = '/usageSettings';

  final GlobalUsageSource? source;

  void _save(void Function(UserPreferences prefs) change) {
    HapticFeedback.lightImpact();
    FFAppState().update(() => FFAppState().updateUserPreferences((prefs) {
          change(prefs);
          return prefs;
        }));
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final prefs = context.watch<FFAppState>().userPreferences;
    String? chosen(GlobalUsageSource usage) => prefs.usageHomeWindow ?? defaultHomeWindow(usage.groups, firstFetchDone: usage.firstFetchDone);
    return UsageReader(
      source: source,
      builder: (context, usage) => Scaffold(
        backgroundColor: theme.secondaryBackground,
        appBar: AppBar(
          backgroundColor: theme.secondaryBackground,
          automaticallyImplyLeading: false,
          centerTitle: true,
          elevation: 0.0,
          leading: Align(
            alignment: const AlignmentDirectional(1.0, 0.0),
            child: FlutterFlowIconButton(
              borderRadius: 10.0,
              buttonSize: 40.0,
              fillColor: theme.primaryBackground,
              icon: Icon(Icons.chevron_left_rounded, color: theme.secondaryText, size: 24.0),
              onPressed: () {
                HapticFeedback.lightImpact();
                context.safePop();
              },
            ),
          ),
          title: Text(l10n.usageTitle, style: theme.titleLarge.override(font: GoogleFonts.sourceSans3(), letterSpacing: 0.0)),
          actions: [UsageRefreshButton(usage: usage), const SizedBox(width: 8.0)],
        ),
        body: SafeArea(
          bottom: false,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16.0, 16.0, 16.0, 32.0),
            children: [
              _SettingSwitch(
                title: l10n.usageShowOnHome,
                description: l10n.usageShowOnHomeHint,
                value: prefs.usageOnHome,
                onChanged: (on) => _save((p) => p.usageOnHome = on),
              ),
              const SizedBox(height: 12.0),
              _SettingSwitch(
                title: l10n.usageShowLeft,
                description: l10n.usageShowLeftHint,
                value: prefs.usageShowLeft,
                onChanged: (on) => _save((p) => p.usageShowLeft = on),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(4.0, 24.0, 4.0, 8.0),
                child: Text(l10n.usageLimits, style: usageTextStyle(context, color: theme.secondaryText)),
              ),
              if (usage.groups.isEmpty)
                UsageEmpty(fetching: usage.fetching)
              else ...[
                for (final group in usage.groups)
                  _LimitCard(
                    group: group,
                    chosen: chosen(usage),
                    showLeft: prefs.usageShowLeft,
                    onChoose: (key) => _save((p) => p.usageHomeWindow = key),
                  ),
                if (chosen(usage) case final key? when usageWindowFor(usage.groups, key) == null) _Note(l10n.usageLimitNoData),
                if (usage.groups.any((group) => group.accounts.length > 1)) _Note(l10n.usageMostUsed),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _SettingSwitch extends StatelessWidget {
  const _SettingSwitch({required this.title, required this.description, required this.value, required this.onChanged});

  final String title;
  final String description;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return MergeSemantics(
      child: Container(
        padding: const EdgeInsets.fromLTRB(16.0, 10.0, 12.0, 10.0),
        decoration: BoxDecoration(color: theme.primaryBackground, borderRadius: BorderRadius.circular(14.0)),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: usageTextStyle(context, size: 17.0)),
                  Text(description, style: usageTextStyle(context, size: 13.0, color: theme.secondaryText)),
                ],
              ),
            ),
            const SizedBox(width: 12.0),
            Switch.adaptive(value: value, onChanged: onChanged),
          ],
        ),
      ),
    );
  }
}

class _Note extends StatelessWidget {
  const _Note(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(4.0, 0.0, 4.0, 8.0),
        child: Text(text, style: usageTextStyle(context, size: 13.0, color: FlutterFlowTheme.of(context).secondaryText)),
      );
}

class _LimitCard extends StatelessWidget {
  const _LimitCard({required this.group, required this.chosen, required this.showLeft, required this.onChoose});

  final ProviderUsageGroup group;
  final String? chosen;
  final bool showLeft;
  final ValueChanged<String> onChoose;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Container(
      margin: const EdgeInsets.only(bottom: 12.0),
      padding: const EdgeInsets.symmetric(vertical: 8.0),
      decoration: BoxDecoration(
        color: theme.primaryBackground,
        border: Border.all(color: theme.alternate),
        borderRadius: BorderRadius.circular(14.0),
      ),
      child: Material(
        type: MaterialType.transparency,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16.0, 8.0, 16.0, 4.0),
              child: Row(
                children: [
                  AgentTypeIconWidget(agentTypeName: group.provider, size: 16.0),
                  const SizedBox(width: 8.0),
                  Text(usageProviderLabel(group.provider), style: usageTextStyle(context, size: 15.0, weight: FontWeight.w600)),
                ],
              ),
            ),
            for (final window in group.highestWindows) _limitRow(context, window),
          ],
        ),
      ),
    );
  }

  Widget _limitRow(BuildContext context, UsageWindow window) {
    final theme = FlutterFlowTheme.of(context);
    final key = usageWindowKey(group.provider, window.id);
    final selected = key == chosen;
    return MergeSemantics(
      child: Semantics(
        inMutuallyExclusiveGroup: true,
        checked: selected,
        child: InkWell(
          onTap: () => onChoose(key),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 12.0),
            child: Row(
              children: [
                Expanded(child: Text(window.label, style: usageTextStyle(context, size: 15.0))),
                const SizedBox(width: 8.0),
                Text(
                  usagePercentText(AppLocalizations.of(context), window.usedPct, left: showLeft),
                  style: usageTextStyle(context, color: theme.secondaryText),
                ),
                const SizedBox(width: 12.0),
                Icon(
                  selected ? Icons.radio_button_checked_rounded : Icons.radio_button_unchecked_rounded,
                  size: 22.0,
                  color: selected ? theme.primary : theme.secondaryText,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
