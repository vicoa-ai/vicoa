import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';

import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/l10n/app_localizations.dart';
import 'global_usage.dart';
import 'global_usage_source.dart';
import 'usage_cards.dart';
import 'usage_reader.dart';

/// The one place to choose what Home's usage line shows. It reads usage even
/// while the line is off, so there are limits to tick.
class UsageSettingsWidget extends StatelessWidget {
  const UsageSettingsWidget({super.key, this.source});

  static String routeName = 'UsageSettings';
  static String routePath = '/usageSettings';

  /// Null for the app's own.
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
              else
                for (final card in usageAccountCards(
                  usage.groups,
                  showLeft: prefs.usageShowLeft,
                  choice: HomeWindowChoice(
                    keys: homeWindowKeys(prefs.usageHomeWindows, usage.groups),
                    onToggle: (key) => _save((p) => p.usageHomeWindows = toggleHomeWindow(p.usageHomeWindows, usage.groups, key)),
                  ),
                ))
                  Container(
                    margin: const EdgeInsets.only(bottom: 12.0),
                    padding: const EdgeInsets.all(16.0),
                    decoration: BoxDecoration(
                      color: theme.primaryBackground,
                      border: Border.all(color: theme.alternate),
                      borderRadius: BorderRadius.circular(14.0),
                    ),
                    child: Material(type: MaterialType.transparency, child: card),
                  ),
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
