import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/backend/agent_catalog.dart';
import '/components/agent_model_picker/agent_picker_data.dart' show modeIcon;
import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/components/motion.dart';
import '/custom_code/utils/run_with.dart';
import '/custom_code/utils/setting_changes.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// [from] is null when nobody said what it was before.
typedef ChangeText = ({String? from, String to});

({String? model, String? effort}) _partsOf(RunSettings settings, CatalogAgent? agent) {
  final named = switch (settings.model) { final model? => modelName(agent, model), null => null };
  final effort = settings.effort;
  return (model: named?.model, effort: effort != null && effort.isNotEmpty ? effortLabel(effort, agent) : named?.effort);
}

/// "Opus 5.6 High" to "Fable 5.2 Max"; the part that stays is left out. Null
/// when it only changes the effort ([describeEffortChange]).
ChangeText? describeModelChange(AppLocalizations l10n, SettingChange change, CatalogAgent? agent) {
  final before = _partsOf(change.from, agent);
  final after = _partsOf(change.to, agent);
  final model = after.model;
  if (model == null || model == before.model) return null;
  final effortChanged = after.effort != null && after.effort != before.effort;
  String withEffort(String model, String? effort) => effortChanged && effort != null ? '$model $effort' : model;
  final now = withEffort(model, after.effort);
  final old = before.model;
  return old == null ? (from: null, to: l10n.chatChangeSwitchedTo(now)) : (from: withEffort(old, before.effort), to: now);
}

ChangeText? describeEffortChange(AppLocalizations l10n, SettingChange change, CatalogAgent? agent) {
  final before = _partsOf(change.from, agent);
  final after = _partsOf(change.to, agent);
  final effort = after.effort;
  if (effort == null || effort == before.effort || (after.model != null && after.model != before.model)) return null;
  final old = before.effort;
  return old == null ? (from: null, to: l10n.chatChangeEffortSet(effort)) : (from: l10n.chatChangeEffort(old), to: effort);
}

ChangeText? describeModeChange(AppLocalizations l10n, SettingChange change, CatalogAgent? agent) {
  final SettingChange(:from, :to) = change;
  final mode = to.mode;
  if (mode == null) return null;
  String label(String id) {
    for (final entry in agent?.modes ?? const <CatalogEnumEntry>[]) {
      if (entry.id == id) return entry.label;
    }
    return permissionModeLabel(agent, id);
  }

  final old = from.mode;
  return old == null ? (from: null, to: l10n.chatChangeSwitchedTo(label(mode))) : (from: label(old), to: label(mode));
}

/// "Opus 5.6 High", or the agent's name when nothing more is known.
String describeRun(RunSettings settings, CatalogAgent? agent) {
  final run = [_partsOf(settings, agent).model, _partsOf(settings, agent).effort].nonNulls.join(' ');
  return run.isNotEmpty ? run : agent?.label ?? customAgentLabel(settings.agent ?? '');
}

/// What the user changed the session to, where the change took effect. A change
/// of agent or model gets a line across the chat; an effort or a mode is too
/// small a change for one.
class SettingChangeLines extends StatelessWidget {
  const SettingChangeLines({super.key, required this.change, required this.agentId, required this.agentOf, this.starting = false});

  final SettingChange change;

  /// The agent that ran when the change was made.
  final String? agentId;
  final CatalogAgent? Function(String? agentId) agentOf;

  /// The new agent is on its way up.
  final bool starting;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = FlutterFlowTheme.of(context);
    final SettingChange(:from, :to) = change;
    final agent = agentOf(agentId);
    // A step under the 18 of a message.
    final style = theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 16.0, letterSpacing: 0.0, color: theme.primaryText.withValues(alpha: 0.85));
    final quiet = style.copyWith(color: theme.secondaryText);

    Widget text(String value, TextStyle style) => Text(value, maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
    Widget icon(IconData data, TextStyle style) => Icon(data, size: 16.0, color: style.color);
    Widget arrow(TextStyle style) => icon(Icons.arrow_forward_rounded, style);
    Widget mark(String? id) => AgentTypeIconWidget(agentTypeName: id, size: 16.0);
    Widget row(List<Widget> children) => Row(mainAxisSize: MainAxisSize.min, spacing: 6.0, children: children);

    /// [before] and [after] side by side, or one under the other when they are
    /// too long for that.
    Widget pair(List<Widget> before, List<Widget> after) => Wrap(alignment: WrapAlignment.center, spacing: 6.0, runSpacing: 2.0, children: [if (before.isNotEmpty) row(before), row(after)]);

    Widget divider(Widget child) {
      final line = Expanded(child: Divider(height: 1.0, thickness: 1.0, color: theme.secondaryText.withValues(alpha: 0.18)));
      return Row(spacing: 10.0, children: [
        line,
        ConstrainedBox(constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.8), child: child),
        line,
      ]);
    }

    Widget small(ChangeText change, {IconData? before, IconData? after}) => pair(
          [if (change.from case final old?) ...[if (before != null) icon(before, quiet), Flexible(child: text(old, quiet))]],
          [if (change.from != null) arrow(quiet), if (after != null) icon(after, quiet), Flexible(child: text(change.to, quiet))],
        );

    final model = to.agent == null ? describeModelChange(l10n, change, agent) : null;
    final effort = to.agent == null ? describeEffortChange(l10n, change, agent) : null;
    final mode = describeModeChange(l10n, change, agent);
    return Semantics(
      container: true,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 12.0),
        child: Column(mainAxisSize: MainAxisSize.min, spacing: 8.0, children: [
          if (to.agent case final next?)
            divider(pair(
              [if (from.agent case final old?) ...[mark(old), Flexible(child: text(describeRun(from, agentOf(old)), style))]],
              [
                if (from.agent != null) arrow(style),
                mark(next),
                Flexible(
                  child: AnimatedSwitcher(
                    duration: Motion.swap,
                    child: starting
                        ? KeyedSubtree(
                            key: const ValueKey('starting'),
                            child: row([
                              SizedBox.square(dimension: 13.0, child: CircularProgressIndicator(strokeWidth: 1.5, color: style.color)),
                              Flexible(child: text(l10n.chatChangeStarting, style)),
                            ]),
                          )
                        : text(describeRun(to, agentOf(next)), style),
                  ),
                ),
              ],
            )),
          if (model != null)
            divider(pair(
              [if (model.from case final old?) ...[mark(agentId), Flexible(child: text(old, style))]],
              [if (model.from == null) mark(agentId) else arrow(style), Flexible(child: text(model.to, style))],
            )),
          if (mode != null || effort != null)
            Wrap(alignment: WrapAlignment.center, spacing: 18.0, runSpacing: 6.0, children: [
              if (mode != null) small(mode, before: modeIcon(from.mode ?? ''), after: modeIcon(to.mode ?? '')),
              if (effort != null) small(effort),
            ]),
        ]),
      ),
    );
  }
}
