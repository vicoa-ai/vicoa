import 'dart:math' as math;

import 'package:collection/collection.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/backend/agent_catalog.dart';
import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/components/motion.dart';
import '/components/principal_avatar/principal_avatar.dart';
import '/components/scroll_row.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/tasks/task_pickers.dart' show PickerOption;
import 'agent_picker_data.dart';
import 'picker_row.dart';
import 'picker_setting_row.dart';

/// The bottom sheet where the agent, its model, its effort and its mode are
/// chosen. A pick applies at once and leaves the sheet open. [read] is asked
/// again after a pick and whenever [changes] fires.
Future<void> showAgentModelPicker(BuildContext context, {required AgentPickerData? Function() read, Listenable? changes}) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _AgentModelPicker(read: read, changes: changes),
    );

class _AgentModelPicker extends StatefulWidget {
  const _AgentModelPicker({required this.read, required this.changes});

  final AgentPickerData? Function() read;
  final Listenable? changes;

  @override
  State<_AgentModelPicker> createState() => _AgentModelPickerState();
}

class _AgentModelPickerState extends State<_AgentModelPicker> {
  static const double _tabExtent = 48.0;

  final TextEditingController _query = TextEditingController();
  bool _searching = false;
  bool _savedOpen = false;

  /// What a closing row still shows.
  PickerAgent? _lastWithEfforts;
  ModeChoice? _lastMode;

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  void _apply(VoidCallback pick) {
    HapticFeedback.selectionClick();
    pick();
    setState(() {
      _savedOpen = false;
      _searching = false;
      _query.clear();
    });
  }

  void _toggleSaved() {
    HapticFeedback.selectionClick();
    setState(() => _savedOpen = !_savedOpen);
  }

  void _setSearching(bool searching) => setState(() {
        _searching = searching;
        _savedOpen = false;
        _query.clear();
      });

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final media = MediaQuery.of(context);
    final keyboard = media.viewInsets.bottom;
    final height = math.min(math.min(media.size.height * 0.64, 452.0), media.size.height - keyboard - media.viewPadding.top - 12.0);
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: Container(
        height: height,
        decoration: BoxDecoration(color: theme.secondaryBackground, borderRadius: const BorderRadius.vertical(top: Radius.circular(24.0))),
        child: Semantics(
          scopesRoute: true,
          namesRoute: true,
          label: AppLocalizations.of(context).agentPickerTitle,
          explicitChildNodes: true,
          child: ListenableBuilder(
            listenable: widget.changes ?? const AlwaysStoppedAnimation(0),
            builder: (context, _) {
              final data = widget.read();
              return data == null ? const SizedBox.expand() : _content(context, data);
            },
          ),
        ),
      ),
    );
  }

  Widget _content(BuildContext context, AgentPickerData data) {
    final theme = FlutterFlowTheme.of(context);
    final showsSaved = _savedOpen || data.saved?.selected != null;
    final query = _searching ? _query.text.trim().toLowerCase() : '';
    final showsSettings = !_searching && !showsSaved;
    final showsEfforts = showsSettings && data.current.efforts.isNotEmpty;
    if (showsEfforts) _lastWithEfforts = data.current;
    final showsMode = showsSettings && data.mode != null && data.mode!.modes.isNotEmpty;
    if (showsMode) _lastMode = data.mode;
    final line = theme.secondaryText.withValues(alpha: 0.12);
    return Column(children: [
      Container(margin: const EdgeInsets.only(top: 12.0, bottom: 8.0), width: 50.0, height: 4.0, decoration: BoxDecoration(color: theme.alternate, borderRadius: BorderRadius.circular(8.0))),
      SizedBox(
        height: 52.0,
        child: AnimatedSwitcher(
          duration: Motion.swap,
          child: _searching ? _searchField(context, data) : _header(context, data, showsSaved),
        ),
      ),
      Divider(height: 1.0, thickness: 1.0, color: line),
      Expanded(
        child: AnimatedSwitcher(
          duration: Motion.swap,
          child: KeyedSubtree(
            key: ValueKey(query.isNotEmpty ? 'search' : (showsSaved ? 'saved' : data.current.id)),
            child: query.isNotEmpty
                ? _results(context, data, query)
                : showsSaved
                    ? _savedAgents(context, data)
                    : _models(context, data),
          ),
        ),
      ),
      Collapse(open: showsEfforts, builder: (context) => _effortRow(context, data, _lastWithEfforts!)),
      Collapse(open: showsMode, builder: (context) => _modeRow(_lastMode!)),
      if (data.note case final note?)
        Padding(
          padding: const EdgeInsets.fromLTRB(20.0, 10.0, 20.0, 0.0),
          child: Text(note, style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText)),
        ),
      SizedBox(height: math.max(8.0, MediaQuery.viewPaddingOf(context).bottom - MediaQuery.viewInsetsOf(context).bottom)),
    ]);
  }

  Widget _header(BuildContext context, AgentPickerData data, bool showsSaved) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final canPick = data.onPick != null;
    final saved = data.saved;
    final chosen = saved?.selected;
    return Padding(
      key: const ValueKey('agents'),
      padding: const EdgeInsets.symmetric(horizontal: 8.0),
      child: Row(children: [
        Expanded(
          child: ScrollRow(
            itemExtent: _tabExtent,
            startAt: data.agents.indexWhere((agent) => agent.id == data.current.id),
            children: [
              for (final agent in data.agents)
                PickerTab(
                  label: agent.label,
                  selected: !showsSaved && agent.id == data.current.id,
                  onTap: canPick ? () => _apply(() => data.onPick!((agentId: agent.id, model: null, effort: null))) : null,
                  child: AgentTypeIconWidget(agentTypeName: agent.id, size: 22.0),
                ),
            ],
          ),
        ),
        if (saved != null && saved.profiles.isNotEmpty)
          SizedBox(
            width: _tabExtent,
            child: PickerTab(
              label: chosen == null ? l10n.agentConfigMyAgents : profileNameOf(chosen),
              selected: showsSaved,
              onTap: _toggleSaved,
              child: IconSwap(
                state: chosen == null ? 'none' : profileIdOf(chosen),
                child: chosen == null ? Icon(Icons.smart_toy_outlined, size: 21.0, color: theme.secondaryText) : SavedAgentAvatar(profile: chosen),
              ),
            ),
          ),
        SizedBox(
          width: _tabExtent,
          child: PickerTab(label: _searchLabel(l10n, data), selected: false, onTap: canPick ? () => _setSearching(true) : null, child: Icon(Icons.search_rounded, size: 22.0, color: theme.secondaryText)),
        ),
      ]),
    );
  }

  String _searchLabel(AppLocalizations l10n, AgentPickerData data) => data.saved?.profiles.isNotEmpty ?? false ? l10n.agentPickerSearchWithAgents : l10n.agentPickerSearch;

  Widget _searchField(BuildContext context, AgentPickerData data) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final text = theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 16.0, letterSpacing: 0.0);
    return Padding(
      key: const ValueKey('search'),
      padding: const EdgeInsets.only(left: 20.0, right: 8.0),
      child: Row(children: [
        Icon(Icons.search_rounded, size: 20.0, color: theme.secondaryText),
        const SizedBox(width: 10.0),
        Expanded(
          child: TextField(
            controller: _query,
            autofocus: true,
            autocorrect: false,
            style: text,
            decoration: InputDecoration(isCollapsed: true, border: InputBorder.none, hintText: _searchLabel(l10n, data), hintStyle: text.copyWith(color: theme.secondaryText)),
            onChanged: (_) => setState(() {}),
          ),
        ),
        SizedBox(width: _tabExtent, child: PickerTab(label: l10n.agentPickerCloseSearch, selected: false, onTap: () => _setSearching(false), child: Icon(Icons.close_rounded, size: 20.0, color: theme.secondaryText))),
      ]),
    );
  }

  Widget _models(BuildContext context, AgentPickerData data) {
    final current = data.current;
    return PickerList(
      title: current.label,
      startAt: current.models.indexWhere((model) => model.id == current.model),
      empty: AppLocalizations.of(context).agentPickerOwnModel,
      rows: [
        for (final model in current.models)
          PickerRow(
            label: model.label,
            detail: modelSublabel(model.id, model.label),
            selected: model.id == current.model,
            onTap: data.onPick == null ? null : () => _apply(() => data.onPick!((agentId: current.id, model: model.id, effort: null))),
          ),
      ],
    );
  }

  Widget _effortRow(BuildContext context, AgentPickerData data, PickerAgent agent) => PickerSettingRow(
        label: AppLocalizations.of(context).agentConfigEffort,
        options: [for (final effort in agent.efforts) PickerOption(value: effort.id, label: effort.label)],
        selected: agent.effort,
        onPick: data.onPick == null
            ? null
            : (id) {
                final modelId = agent.efforts.firstWhere((effort) => effort.id == id).modelId;
                _apply(() => data.onPick!((agentId: agent.id, model: modelId, effort: modelId == null ? id : null)));
              },
      );

  Widget _modeRow(ModeChoice choice) => PickerSettingRow(
        label: choice.label,
        options: [for (final mode in choice.modes) PickerOption(value: mode.id, label: mode.label, leading: Icon(modeIcon(mode.id), size: 18.0, color: FlutterFlowTheme.of(context).secondaryText))],
        selected: choice.selected,
        onPick: choice.onPick == null ? null : (mode) => _apply(() => choice.onPick!(mode)),
      );

  PickerRow _savedRow(BuildContext context, AgentPickerData data, SavedAgentChoice saved, Map<dynamic, dynamic> profile) {
    final blocked = saved.blockedReason?.call(profile);
    final agentId = profile['agent']?.toString() ?? '';
    final runsOn = data.agents.firstWhereOrNull((agent) => agent.id == agentId)?.label ?? customAgentLabel(agentId);
    final chosen = saved.selected;
    return PickerRow(
      label: profileNameOf(profile),
      detail: blocked ?? runsOn,
      leading: SavedAgentAvatar(profile: profile),
      selected: chosen != null && profileIdOf(chosen) == profileIdOf(profile),
      onTap: blocked != null || data.onPick == null ? null : () => _apply(() => saved.onPick(profile)),
    );
  }

  Widget _savedAgents(BuildContext context, AgentPickerData data) {
    final l10n = AppLocalizations.of(context);
    final saved = data.saved!;
    return ListView(padding: const EdgeInsets.only(bottom: 8.0), children: [
      for (final (index, group) in groupSavedAgents(saved.profiles, saved.teamNames, ownLabel: l10n.agentConfigMyAgents, teamLabel: l10n.agentConfigTeam).indexed) ...[
        PickerListTitle(group.label),
        if (index == 0)
          PickerRow(
            label: l10n.agentPickerNoSavedAgent,
            leading: SizedBox.square(dimension: 24.0, child: Icon(Icons.block_rounded, size: 17.0, color: FlutterFlowTheme.of(context).secondaryText)),
            selected: saved.selected == null,
            onTap: data.onPick == null ? null : () => _apply(() => saved.onPick(null)),
          ),
        for (final profile in group.profiles) _savedRow(context, data, saved, profile),
      ],
    ]);
  }

  Widget _results(BuildContext context, AgentPickerData data, String query) {
    final l10n = AppLocalizations.of(context);
    final saved = data.saved;
    bool matches(String text) => text.toLowerCase().contains(query);
    final profiles = [for (final profile in saved?.profiles.whereType<Map>() ?? const <Map<dynamic, dynamic>>[]) if (matches(profileNameOf(profile))) profile];
    final models = [
      for (final agent in [data.current, ...data.agents.where((agent) => agent.id != data.current.id)])
        for (final model in agent.models)
          if (matches('${agent.label} ${model.label} ${model.id}')) (agent: agent, model: model),
    ];
    return ListView(
      padding: const EdgeInsets.symmetric(vertical: 8.0),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      children: [
        if (saved != null) for (final profile in profiles) _savedRow(context, data, saved, profile),
        for (final (:agent, :model) in models)
          PickerRow(
            label: model.label,
            detail: modelSublabel(model.id, model.label) ?? agent.label,
            leading: SizedBox.square(dimension: 24.0, child: Center(child: AgentTypeIconWidget(agentTypeName: agent.id, size: 18.0))),
            selected: saved?.selected == null && agent.id == data.current.id && model.id == data.current.model,
            onTap: () => _apply(() => data.onPick!((agentId: agent.id, model: model.id, effort: null))),
          ),
        if (profiles.isEmpty && models.isEmpty) PickerEmpty(saved?.profiles.isNotEmpty ?? false ? l10n.agentPickerNothingMatches : l10n.agentPickerNoModelMatch),
      ],
    );
  }
}

class SavedAgentAvatar extends StatelessWidget {
  const SavedAgentAvatar({super.key, required this.profile, this.size = PrincipalAvatarSize.sm});

  final Map<dynamic, dynamic> profile;
  final PrincipalAvatarSize size;

  @override
  Widget build(BuildContext context) => PrincipalAvatar(
        type: PrincipalType.agent,
        id: profileIdOf(profile),
        name: profileNameOf(profile),
        avatarImageUri: profile['avatar_image_uri']?.toString(),
        emoji: profile['emoji']?.toString(),
        updatedAt: profile['updated_at']?.toString(),
        size: size,
      );
}
