import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/l10n/app_localizations.dart';
import 'global_usage_source.dart';
import 'usage_cards.dart';
import 'usage_reader.dart';
import 'usage_settings_widget.dart';

/// Every account's plan limits, opened from Home's line.
void showUsageSheet(BuildContext context, {GlobalUsageSource? source}) {
  unawaited(showModalBottomSheet<void>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    builder: (sheetContext) => _UsageSheet(
      source: source,
      onSettings: () {
        Navigator.of(sheetContext).pop();
        unawaited(context.pushNamed(UsageSettingsWidget.routeName));
      },
    ),
  ));
}

class _UsageSheet extends StatelessWidget {
  const _UsageSheet({required this.source, required this.onSettings});

  final GlobalUsageSource? source;
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final showLeft = context.watch<FFAppState>().userPreferences.usageShowLeft;
    return Container(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.8),
      decoration: BoxDecoration(
        color: theme.secondaryBackground,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(20.0)),
      ),
      child: SafeArea(
        top: false,
        child: UsageReader(
          source: source,
          builder: (context, usage) {
            final cards = usageAccountCards(usage.groups, showLeft: showLeft);
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const SizedBox(height: 12.0),
                Center(
                  child: Container(
                    width: 36.0,
                    height: 4.0,
                    decoration: BoxDecoration(
                      color: theme.secondaryText.withValues(alpha: 0.3),
                      borderRadius: BorderRadius.circular(2.0),
                    ),
                  ),
                ),
                Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(20.0, 8.0, 8.0, 0.0),
                  child: Row(
                    children: [
                      Expanded(child: Text(l10n.usageTitle, style: usageTextStyle(context, size: 17.0, weight: FontWeight.w600))),
                      UsageRefreshButton(usage: usage),
                      IconButton(
                        tooltip: l10n.usageSettings,
                        onPressed: onSettings,
                        icon: Icon(Icons.tune_rounded, size: 22.0, color: theme.secondaryText),
                      ),
                    ],
                  ),
                ),
                Flexible(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(20.0, 8.0, 20.0, 20.0),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: cards.isEmpty
                          ? [UsageEmpty(fetching: usage.fetching)]
                          : [
                              for (final (i, card) in cards.indexed) ...[
                                if (i > 0) Divider(height: 32.0, thickness: 1.0, color: theme.alternate),
                                card,
                              ],
                            ],
                    ),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
