import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/backend/agent_catalog.dart';
import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/components/principal_avatar/principal_avatar.dart';
import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// Bottom-sheet for choosing agent + per-agent model / effort / permission.
///
/// Default shape: new-session usage — all dimensions editable, title "Agent",
/// 0.55 screen height.
///
/// Chat usage: pass [hideAgentSelector] = true to hide the Agent dropdown
/// (agent can't change mid-session), [title] = 'Model Config',
/// [heightFraction] = 0.5 for a more compact sheet, [freezeModelAndEffort] =
/// true so the Model + Effort dropdowns are visible but disabled (only
/// Permission / Mode are live-editable mid-chat), and [footerNote] to surface
/// the "coming soon" affordance.
///
/// The sheet shows [initial] reconciled against the catalog (an effort the
/// model doesn't take shows as the model's default) but returns [initial]
/// with the user's edits over it, never a resolved fallback: a model the
/// lists don't name yet stays as picked, and an effort comes back with a
/// model that takes it. [keepUnlistedModel] keeps a model the catalog doesn't
/// list in that view too (the running model in a session's gear, or a stored
/// one while a machine's lists load).
///
/// [lists], when given, replaces [catalog] and [keepUnlistedModel] with what
/// it holds as it changes, so the sheet follows a machine's lists landing
/// while it is open. [rememberedConfigs] is each agent's stored config, which
/// switching agents in the sheet starts from; [onAgentSwitched] hears about
/// the switch (the new-session screen fetches that agent's models).
Future<SessionConfig?> showAgentConfigSheet({
  required BuildContext context,
  required AgentCatalog catalog,
  required SessionConfig initial,
  bool hideAgentSelector = false,
  String? title,
  double heightFraction = 0.65,
  bool freezeModelAndEffort = false,
  bool freezePermission = false,
  bool freezeOpencodeMode = false,
  String? footerNote,
  Map<String, bool>? availableAgents,
  bool keepUnlistedModel = true,
  ValueListenable<PickerLists?>? lists,
  Map<String, SessionConfig> rememberedConfigs = const {},
  ValueChanged<String>? onAgentSwitched,
}) async {
  return showModalBottomSheet<SessionConfig>(
    context: context,
    isScrollControlled: true,
    useSafeArea: false,
    backgroundColor: Colors.transparent,
    builder: (ctx) => _AgentConfigSheet(
      catalog: catalog,
      initial: initial,
      hideAgentSelector: hideAgentSelector,
      title: title,
      heightFraction: heightFraction,
      freezeModelAndEffort: freezeModelAndEffort,
      freezePermission: freezePermission,
      freezeOpencodeMode: freezeOpencodeMode,
      footerNote: footerNote,
      availableAgents: availableAgents,
      keepUnlistedModel: keepUnlistedModel,
      lists: lists,
      rememberedConfigs: rememberedConfigs,
      onAgentSwitched: onAgentSwitched,
    ),
  );
}

/// What [showAutomationAgentSheet] returns: the config, and the saved agent
/// the automation follows (null for a plain agent).
class AgentPick {
  const AgentPick(this.config, this.agentProfileId);
  final SessionConfig config;
  final String? agentProfileId;
}

/// The automation editor's Agent sheet: [showAgentConfigSheet] with the
/// caller's saved agents ([savedAgents], `/api/v1/agents` rows) at the top of
/// the Agent dropdown, as on the web. Picking one hides the Model / Effort /
/// Permission rows, since each run uses that agent's own config; picking a
/// plain agent brings them back.
///
/// [teamNames] names the team groups (team id → name). Pass
/// [machineSupportsInstructions] = false for a daemon too old to carry a
/// saved agent's instructions: agents that have some are then offered as
/// unavailable rather than left to run without them.
///
/// Unlike the new-session sheet this returns the config as shown (reconciled
/// against [catalog]): an automation stores what its runs send. Pass the
/// selected machine's lists merged into [catalog], and [keepUnlistedModel] =
/// false once they have loaded.
Future<AgentPick?> showAutomationAgentSheet({
  required BuildContext context,
  required AgentCatalog catalog,
  required SessionConfig initial,
  required List<dynamic> savedAgents,
  String? initialAgentProfileId,
  Map<String, String> teamNames = const {},
  bool machineSupportsInstructions = true,
  Map<String, bool>? availableAgents,
  bool keepUnlistedModel = true,
}) async {
  return showModalBottomSheet<AgentPick>(
    context: context,
    isScrollControlled: true,
    useSafeArea: false,
    backgroundColor: Colors.transparent,
    builder: (ctx) => _AgentConfigSheet(
      catalog: catalog,
      initial: initial,
      availableAgents: availableAgents,
      savedAgents: savedAgents,
      initialAgentProfileId: initialAgentProfileId,
      teamNames: teamNames,
      machineSupportsInstructions: machineSupportsInstructions,
      keepUnlistedModel: keepUnlistedModel,
    ),
  );
}

class _AgentConfigSheet extends StatefulWidget {
  const _AgentConfigSheet({
    required this.catalog,
    required this.initial,
    this.hideAgentSelector = false,
    this.title,
    this.heightFraction = 0.65,
    this.freezeModelAndEffort = false,
    this.freezePermission = false,
    this.freezeOpencodeMode = false,
    this.footerNote,
    this.availableAgents,
    this.savedAgents,
    this.initialAgentProfileId,
    this.teamNames = const {},
    this.machineSupportsInstructions = true,
    this.keepUnlistedModel = true,
    this.lists,
    this.rememberedConfigs = const {},
    this.onAgentSwitched,
  });
  final AgentCatalog catalog;
  final SessionConfig initial;
  final bool hideAgentSelector;
  final String? title;
  final double heightFraction;
  final bool freezeModelAndEffort;
  final bool freezePermission;
  final bool freezeOpencodeMode;
  final String? footerNote;

  /// Machine `available_agents` map. When provided, the Agent dropdown only
  /// offers agents the selected machine's daemon reports as installed
  /// (mirrors the machine-detail Agents section). Null = no metadata (old
  /// daemon) → show the full catalog.
  final Map<String, bool>? availableAgents;

  /// Set only by [showAutomationAgentSheet]: saved agents to offer, and the
  /// sheet then returns an [AgentPick] instead of a bare [SessionConfig].
  final List<dynamic>? savedAgents;
  final String? initialAgentProfileId;
  final Map<String, String> teamNames;
  final bool machineSupportsInstructions;

  final bool keepUnlistedModel;
  final ValueListenable<PickerLists?>? lists;
  final Map<String, SessionConfig> rememberedConfigs;
  final ValueChanged<String>? onAgentSwitched;

  @override
  State<_AgentConfigSheet> createState() => _AgentConfigSheetState();
}

// Dropdown values for the saved-agent part of the Agent picker. Plain agents
// use their catalog id, which never carries a colon.
const String _profileValuePrefix = 'profile:';
const String _headerValuePrefix = 'header:';
const String _dividerValue = 'divider:';

String? _profileId(dynamic profile) =>
    profile is Map ? profile['id']?.toString() : null;

/// A saved agent's config as stored; the sheet reconciles what it shows.
SessionConfig _profileConfig(dynamic profile) {
  final raw = profile is Map ? profile['config'] : null;
  return SessionConfig.fromJson({
    if (raw is Map) ...Map<String, dynamic>.from(raw),
    'agent': (profile as Map)['agent']?.toString() ?? 'claude',
  });
}

class _AgentConfigSheetState extends State<_AgentConfigSheet> {
  /// What the user picked: [_AgentConfigSheet.initial] with their edits over
  /// it. What the rows show is [_view].
  late SessionConfig _config;

  /// The saved agent selected in the picker. Kept as given when it isn't in
  /// [_AgentConfigSheet.savedAgents] (archived, or the list didn't load), so
  /// confirming without touching the picker never unlinks it by accident.
  String? _agentProfileId;

  /// Set to the id of an uninstalled agent the user just tapped, so we can
  /// show an inline "not installed" explanation under the Agent dropdown.
  String? _unavailableNoticeAgentId;

  AgentCatalog get _catalog => widget.lists?.value?.catalog ?? widget.catalog;

  bool get _keepUnlistedModel {
    final lists = widget.lists?.value;
    return lists != null ? !lists.settled : widget.keepUnlistedModel;
  }

  /// [_config] as the rows show it and a spawn would send it.
  SessionConfig get _view => _config.reconcileAgainst(_catalog, keepUnlistedModel: _keepUnlistedModel);

  @override
  void initState() {
    super.initState();
    widget.lists?.addListener(_onListsChanged);
    _config = widget.initial;
    _agentProfileId = widget.initialAgentProfileId;
    final profile = _selectedProfile;
    if (profile != null) {
      // Open on the agent as it is now, so switching back to its provider
      // starts from the agent's current settings.
      _config = _profileConfig(profile);
      return;
    }
    // If the initial agent isn't available on this machine, land on the
    // first one that is — never open pointing at an agent the daemon
    // would reject.
    if (!widget.hideAgentSelector && !_isAgentAvailable(_config.agent)) {
      final agents = _visibleAgents();
      if (agents.isNotEmpty) {
        _config = _rememberedFor(agents.first.id);
      }
    }
  }

  @override
  void dispose() {
    widget.lists?.removeListener(_onListsChanged);
    super.dispose();
  }

  void _onListsChanged() {
    if (mounted) setState(() {});
  }

  SessionConfig _rememberedFor(String agentId) => widget.rememberedConfigs[agentId] ?? SessionConfig(agent: agentId);

  dynamic get _selectedProfile {
    final id = _agentProfileId;
    if (id == null) return null;
    for (final p in widget.savedAgents ?? const []) {
      if (_profileId(p) == id) return p;
    }
    return null;
  }

  /// Instructions need a daemon new enough to carry them.
  bool _profileBlocked(dynamic profile) {
    final prompt = profile is Map ? profile['system_prompt']?.toString() : null;
    return (prompt ?? '').trim().isNotEmpty && !widget.machineSupportsInstructions;
  }

  bool _isAgentAvailable(String agentId) {
    final available = widget.availableAgents;
    if (available == null) return true;
    return available[agentId] == true;
  }

  /// Catalog agents filtered to what the machine supports. Falls back to the
  /// full catalog when filtering would leave nothing selectable (defensive:
  /// a machine reporting zero installed agents shouldn't brick the sheet).
  List<CatalogAgent> _visibleAgents() {
    final filtered =
        _catalog.agents.where((a) => _isAgentAvailable(a.id)).toList();
    return filtered.isNotEmpty ? filtered : _catalog.agents;
  }

  /// Inline explanation shown when the user taps an uninstalled agent.
  Widget _unavailableNotice(
      BuildContext context, FlutterFlowTheme theme, String agentId) {
    final l10n = AppLocalizations.of(context);
    final label = _catalog.agentById(agentId)?.label ?? agentId;
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(Icons.info_outline_rounded, size: 15.0, color: theme.secondaryText),
      const SizedBox(width: 8.0),
      Expanded(
        child: Text.rich(
          TextSpan(
            style: theme.bodySmall.override(
              font: GoogleFonts.sourceSans3(),
              fontSize: 13.0,
              color: theme.secondaryText,
              lineHeight: 1.4,
            ),
            children: [
              TextSpan(text: l10n.agentConfigNotInstalledPrefix(label)),
              TextSpan(
                text: 'vicoa daemon',
                style: GoogleFonts.jetBrainsMono(fontSize: 12.0, color: theme.primaryText),
              ),
              TextSpan(text: l10n.agentConfigNotInstalledSuffix),
            ],
          ),
        ),
      ),
    ]);
  }

  /// When the user switches agents inside the sheet, swap to that agent's
  /// remembered config (or a blank one, which shows the defaults). Plan §3.5:
  /// per-agent memory is per-AGENT, not global, so we don't carry [model]
  /// etc. across agent boundaries.
  void _switchAgent(String nextAgentId) {
    if (_agentProfileId != null) {
      // Leaving a saved agent. Same provider: keep its settings as the
      // starting point rather than resetting them.
      setState(() => _agentProfileId = null);
    }
    if (_config.agent == nextAgentId) return;
    setState(() => _config = _rememberedFor(nextAgentId));
    widget.onAgentSwitched?.call(nextAgentId);
  }

  /// Store an edit over what the user picked. An empty [effort] clears it
  /// (the "Default" entry). A value a new model doesn't take (an effort, a
  /// permission mode) shows as that model's default in [_view] and comes back
  /// with a model that takes it.
  void _update({String? model, String? effort, String? permissionMode, String? opencodeMode}) {
    setState(() => _config = _config.merged(model: model, effort: effort, permissionMode: permissionMode, opencodeMode: opencodeMode));
  }

  void _confirm() {
    HapticFeedback.lightImpact();
    if (widget.savedAgents != null) {
      // An automation stores what its runs send.
      Navigator.of(context).pop(AgentPick(_view, _agentProfileId));
    } else {
      Navigator.of(context).pop(_config);
    }
  }

  /// Saved agents grouped by owner (yours, then each team's by name), each
  /// group under a header, then a divider before the plain agents. Empty when
  /// there are none, so the picker is unchanged for people who have none.
  List<DropdownMenuItem<String>> _savedAgentItems(AppLocalizations l10n) {
    final profiles = widget.savedAgents ?? const [];
    if (profiles.isEmpty) return const [];
    final personal = <dynamic>[];
    final byTeam = <String, List<dynamic>>{};
    for (final p in profiles) {
      final teamId = p is Map ? p['team_id']?.toString() : null;
      if (teamId == null || teamId.isEmpty) {
        personal.add(p);
      } else {
        byTeam.putIfAbsent(teamId, () => []).add(p);
      }
    }
    final teamName = {
      for (final id in byTeam.keys) id: widget.teamNames[id] ?? l10n.agentConfigTeam,
    };
    final groups = <(String, String, List<dynamic>)>[
      if (personal.isNotEmpty) ('personal', l10n.agentConfigMyAgents, personal),
      ...(byTeam.keys.toList()..sort((a, b) => teamName[a]!.compareTo(teamName[b]!)))
          .map((id) => (id, teamName[id]!, byTeam[id]!)),
    ];
    return [
      for (final (key, label, members) in groups) ...[
        DropdownMenuItem<String>(
          value: '$_headerValuePrefix$key',
          enabled: false,
          child: Text(label),
        ),
        for (final p in members)
          DropdownMenuItem<String>(
            value: '$_profileValuePrefix${_profileId(p)}',
            child: _OptionRow(
              label: (p as Map)['name']?.toString() ?? '',
              leading: PrincipalAvatar(
                type: PrincipalType.agent,
                id: _profileId(p),
                name: p['name']?.toString(),
                avatarImageUri: p['avatar_image_uri']?.toString(),
                emoji: p['emoji']?.toString(),
                updatedAt: p['updated_at']?.toString(),
                size: PrincipalAvatarSize.sm,
              ),
              trailing: _profileBlocked(p) ? l10n.agentConfigUpdateRequired : null,
              dimmed: _profileBlocked(p),
            ),
          ),
      ],
      const DropdownMenuItem<String>(
        value: _dividerValue,
        enabled: false,
        child: SizedBox.shrink(),
      ),
    ];
  }

  void _pickSavedAgent(String id) {
    dynamic profile;
    for (final p in widget.savedAgents ?? const []) {
      if (_profileId(p) == id) profile = p;
    }
    if (profile == null || _profileBlocked(profile)) return;
    final agentId = (profile as Map)['agent']?.toString() ?? '';
    if (!_isAgentAvailable(agentId)) {
      setState(() => _unavailableNoticeAgentId = agentId);
      return;
    }
    setState(() {
      _unavailableNoticeAgentId = null;
      _agentProfileId = id;
      _config = _profileConfig(profile);
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Container(
      width: double.infinity,
      height: MediaQuery.of(context).size.height * widget.heightFraction,
      decoration: BoxDecoration(
        color: theme.secondaryBackground,
        borderRadius: const BorderRadius.only(topLeft: Radius.circular(24.0), topRight: Radius.circular(24.0)),
      ),
      child: Column(mainAxisSize: MainAxisSize.max, children: [
        _SheetHandle(),
        _SheetHeader(
          title: widget.title ?? AppLocalizations.of(context).agentConfigAgent,
          canConfirm: true,
          onClose: () { HapticFeedback.lightImpact(); Navigator.pop(context); },
          onConfirm: _confirm,
        ),
        Expanded(
          child: SingleChildScrollView(
            padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 0.0),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _buildBody(theme)),
          ),
        ),
      ]),
    );
  }

  /// Wraps a section in IgnorePointer + half opacity when its corresponding
  /// freeze flag is set. Used to grey out Model / Effort (and Permission too,
  /// for Codex) when the sheet opens from a live chat that can't yet change
  /// those dimensions mid-session.
  Widget _freeze(Widget child, bool active) {
    if (!active) return child;
    return Opacity(opacity: 0.5, child: IgnorePointer(child: child));
  }

  List<Widget> _buildBody(FlutterFlowTheme theme) {
    final l10n = AppLocalizations.of(context);
    final catalog = _catalog;
    final widgets = <Widget>[];
    if (!widget.hideAgentSelector) {
      // Show EVERY agent we support, but disable the ones this machine's
      // daemon doesn't have installed (mirrors the machine-detail Agents
      // section's "Not installed" affordance). The user can see what's
      // available elsewhere without being able to pick it here.
      //
      // Installed agents come first, then the uninstalled ones — each group
      // keeps the catalog's given order.
      final catalogAgents = catalog.agents;
      final allAgents = [
        ...catalogAgents.where((a) => _isAgentAvailable(a.id)),
        ...catalogAgents.where((a) => !_isAgentAvailable(a.id)),
      ];
      final disabledAgentIds = <String>{
        for (final a in allAgents)
          if (!_isAgentAvailable(a.id)) a.id,
      };
      final items = [
        ..._savedAgentItems(l10n),
        for (final a in allAgents)
          DropdownMenuItem<String>(
            value: a.id,
            child: _OptionRow(
              label: a.label,
              leading: AgentTypeIconWidget(agentTypeName: a.id, size: 20.0),
              trailing: disabledAgentIds.contains(a.id)
                  ? l10n.agentConfigNotInstalled
                  : null,
              dimmed: disabledAgentIds.contains(a.id),
            ),
          ),
        // Catalog drift guard: keep the current agent selectable even if it
        // isn't in the catalog (so the dropdown never renders blank).
        if (!allAgents.any((a) => a.id == _config.agent))
          DropdownMenuItem<String>(
            value: _config.agent,
            child: _OptionRow(
              label: _config.agent,
              leading: AgentTypeIconWidget(agentTypeName: _config.agent, size: 20.0),
            ),
          ),
      ];
      widgets.addAll([
        _sectionLabel(context, l10n.agentConfigAgent),
        const SizedBox(height: 8),
        _StyledDropdown<String>(
          value: _selectedProfile != null
              ? '$_profileValuePrefix$_agentProfileId'
              : _config.agent,
          items: items,
          onChanged: (v) {
            if (v == null) return;
            if (v.startsWith(_profileValuePrefix)) {
              _pickSavedAgent(v.substring(_profileValuePrefix.length));
              return;
            }
            // Tapping an uninstalled agent doesn't switch to it — instead we
            // surface an inline explanation telling the user to install it and
            // restart the daemon. Selecting an installed agent clears it.
            if (disabledAgentIds.contains(v)) {
              setState(() => _unavailableNoticeAgentId = v);
              return;
            }
            setState(() => _unavailableNoticeAgentId = null);
            _switchAgent(v);
          },
        ),
        if (_unavailableNoticeAgentId != null &&
            disabledAgentIds.contains(_unavailableNoticeAgentId)) ...[
          const SizedBox(height: 10),
          _unavailableNotice(context, theme, _unavailableNoticeAgentId!),
        ],
        const SizedBox(height: 20),
      ]);
    }

    // A saved agent brings its own model, effort and permission, and each run
    // uses them as they are then, so there is nothing more to set here.
    if (_selectedProfile != null) return widgets;

    final agent = catalog.agentById(_config.agent);
    if (agent == null) {
      widgets.add(Text(l10n.agentConfigUnknownAgent));
      return widgets;
    }

    final view = _view;
    final models = agent.models ?? const <CatalogModel>[];
    final modelDef = models.firstWhereOrNull((m) => m.id == view.model);
    if (models.isNotEmpty) {
      widgets.add(_sectionLabel(context, l10n.agentConfigModel));
      widgets.add(const SizedBox(height: 8));
      // One row per model (a family of ids that differ only in their effort
      // is one row, with its own effort picker below); older and hidden
      // models under "More models".
      final rows = pickerModels(agent, view.model);
      DropdownMenuItem<String> item(PickerModel row) {
        final def = models.firstWhereOrNull((m) => m.id == row.id);
        return DropdownMenuItem<String>(
          value: row.id,
          // Fall back to the raw id as the second line for multi-provider
          // agents, where the display name alone can't be picked from.
          child: _OptionRow(label: row.label, description: def?.description ?? modelSublabel(row.id, row.label)),
        );
      }

      var main = [for (final r in rows) if (!r.more) item(r)];
      var more = [for (final r in rows) if (r.more) item(r)];
      if (main.isEmpty) {
        main = more;
        more = [];
      }
      // A model no list names (the session runs one this build's catalog
      // predates, or the machine's lists are still loading): prepend it so
      // the dropdown shows the truth about it instead of rendering blank or
      // silently swapping to a default the session isn't using.
      if (view.model != null && !rows.any((r) => r.id == view.model)) {
        main.insert(0, DropdownMenuItem<String>(
          value: view.model,
          child: _OptionRow(label: view.model!),
        ));
      }
      widgets.add(_freeze(_StyledDropdown<String>(
        value: view.model,
        items: main,
        moreItems: more,
        moreLabel: l10n.agentConfigMoreModels,
        onChanged: (v) => _update(model: v),
      ), widget.freezeModelAndEffort));
      widgets.add(const SizedBox(height: 16));
    }

    widgets.addAll(_effortSection(l10n, agent, view, modelDef));

    if (agent.permissionModes.isNotEmpty) {
      // Common + per-model opt-ins: every non-opt_in entry is shown; opt_in
      // entries appear only when the active model names them in its array.
      final optInsPerm = modelDef?.permissionModes?.toSet() ?? const <String>{};
      final modes = agent.permissionModes.where((e) => !e.optIn || optInsPerm.contains(e.id)).toList();
      widgets.add(_sectionLabel(context, l10n.agentConfigPermission));
      widgets.add(const SizedBox(height: 8));
      widgets.add(_freeze(_StyledDropdown<String>(
        value: view.permissionMode,
        items: modes.map((e) => DropdownMenuItem<String>(value: e.id, child: _OptionRow(label: e.label))).toList(),
        onChanged: (v) => _update(permissionMode: v),
      ), widget.freezePermission));
      widgets.add(const SizedBox(height: 16));
    }

    if (agent.modes.isNotEmpty) {
      widgets.add(_sectionLabel(context, l10n.agentConfigMode));
      widgets.add(const SizedBox(height: 8));
      widgets.add(_freeze(_StyledDropdown<String>(
        value: view.opencodeMode,
        items: agent.modes.map((e) => DropdownMenuItem<String>(value: e.id, child: _OptionRow(label: e.label))).toList(),
        onChanged: (v) => _update(opencodeMode: v),
      ), widget.freezeOpencodeMode));
    }

    final note = widget.footerNote;
    if (note != null && note.isNotEmpty) {
      widgets.add(const SizedBox(height: 16));
      widgets.add(Text(
        note,
        style: theme.bodySmall.override(
          font: GoogleFonts.sourceSans3(fontStyle: FontStyle.italic),
          fontSize: 15.0,
          color: theme.secondaryText,
          fontStyle: FontStyle.italic,
        ),
      ));
      widgets.add(const SizedBox(height: 8));
    }

    return widgets;
  }

  /// The Effort dropdown: the selected model's own efforts when the machine
  /// reported them, else the catalog's list for the agent. Where the effort is
  /// part of the model id (Antigravity) it switches between the model's ids.
  /// An agent with no list of its own (OpenCode, the ACP agents) gets a
  /// "Default" entry first, which sends no effort and leaves the model on its
  /// own; not mid-session, where there is no "unset" to send.
  List<Widget> _effortSection(AppLocalizations l10n, CatalogAgent agent, SessionConfig view, CatalogModel? modelDef) {
    final family = familyEffortChoices(agent, view.model);
    if (family.isNotEmpty) {
      return [
        _sectionLabel(context, l10n.agentConfigEffort),
        const SizedBox(height: 8),
        _freeze(_StyledDropdown<String>(
          value: view.model,
          items: [for (final e in family) DropdownMenuItem<String>(value: e.modelId, child: _OptionRow(label: e.label))],
          onChanged: (v) => _update(model: v),
        ), widget.freezeModelAndEffort),
        const SizedBox(height: 16),
      ];
    }
    final choices = effortChoices(agent, modelDef);
    if (choices.isEmpty) return const [];
    final agentHasList = agentEffortList(agent).isNotEmpty;
    final offerDefault = !agentHasList && !widget.hideAgentSelector;
    final title = usesReasoningEffort(agent.id)
        ? l10n.agentConfigReasoningEffort
        : (agentHasList ? l10n.agentConfigThinkingEffort : l10n.agentConfigEffort);
    return [
      _sectionLabel(context, title),
      const SizedBox(height: 8),
      _freeze(_StyledDropdown<String>(
        value: view.effort ?? (offerDefault ? '' : null),
        items: [
          if (offerDefault) DropdownMenuItem<String>(value: '', child: _OptionRow(label: l10n.agentConfigEffortDefault)),
          for (final e in choices) DropdownMenuItem<String>(value: e.id, child: _OptionRow(label: e.label)),
        ],
        onChanged: (v) => _update(effort: v),
      ), widget.freezeModelAndEffort),
      const SizedBox(height: 16),
    ];
  }
}

Widget _sectionLabel(BuildContext context, String label) {
  final theme = FlutterFlowTheme.of(context);
  return Text(
    label,
    style: theme.labelMedium.override(
      font: GoogleFonts.sourceSans3(),
      fontSize: 15.0,
      fontWeight: FontWeight.w500,
      color: theme.secondaryText,
    ),
  );
}

class _SheetHandle extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(0.0, 12.0, 0.0, 0.0),
      child: Container(
        width: 50.0,
        height: 4.0,
        decoration: BoxDecoration(
          color: FlutterFlowTheme.of(context).alternate,
          borderRadius: BorderRadius.circular(8.0),
        ),
      ),
    );
  }
}

class _SheetHeader extends StatelessWidget {
  const _SheetHeader({required this.title, required this.canConfirm, required this.onClose, required this.onConfirm});
  final String title;
  final bool canConfirm;
  final VoidCallback onClose;
  final VoidCallback onConfirm;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 0.0),
      child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        FlutterFlowIconButton(
          borderColor: theme.alternate,
          borderRadius: 10.0,
          borderWidth: 1.0,
          buttonSize: 40.0,
          icon: Icon(Icons.close_rounded, color: theme.secondaryText, size: 20.0),
          onPressed: onClose,
        ),
        Text(
          title,
          style: theme.bodyMedium.override(
            font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w600),
            fontSize: 19.0,
            fontWeight: FontWeight.w600,
          ),
        ),
        FlutterFlowIconButton(
          borderColor: canConfirm ? theme.primary : theme.alternate,
          borderRadius: 10.0,
          borderWidth: 1.0,
          buttonSize: 40.0,
          fillColor: canConfirm ? theme.primary : null,
          icon: Icon(
            Icons.check_rounded,
            color: canConfirm ? theme.info : theme.secondaryText,
            size: 20.0,
          ),
          onPressed: canConfirm ? onConfirm : null,
        ),
      ]),
    );
  }
}

class _OptionRow extends StatelessWidget {
  const _OptionRow({required this.label, this.description, this.trailing, this.dimmed = false, this.leading});
  final String label;
  final String? description;

  /// Right-aligned note (e.g. "Not installed") for a disabled option.
  final String? trailing;

  /// Mute the label + icon — used for unselectable (uninstalled) agents.
  final bool dimmed;

  /// Optional leading widget (the agent logo in the agent picker).
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final labelStyle = theme.bodyMedium.override(
      font: GoogleFonts.sourceSans3(),
      fontSize: 16.0,
      color: dimmed ? theme.secondaryText.withValues(alpha: 0.5) : null,
    );

    final leadingWidget = leading == null
        ? null
        : (dimmed ? Opacity(opacity: 0.4, child: leading!) : leading!);

    // Label-only row (no description, no trailing note).
    if (description == null && trailing == null) {
      if (leadingWidget == null) {
        return Text(label, style: labelStyle, overflow: TextOverflow.ellipsis);
      }
      return Row(children: [
        leadingWidget,
        const SizedBox(width: 10),
        Flexible(child: Text(label, style: labelStyle, overflow: TextOverflow.ellipsis)),
      ]);
    }

    return Row(children: [
      if (leadingWidget != null) ...[leadingWidget, const SizedBox(width: 10)],
      // Expanded when there's a right-pinned trailing note (so it hugs the
      // right edge consistently); Flexible when sharing the row with a
      // description instead.
      if (trailing != null)
        Expanded(child: Text(label, style: labelStyle, overflow: TextOverflow.ellipsis))
      else
        Flexible(child: Text(label, style: labelStyle, overflow: TextOverflow.ellipsis)),
      if (description != null) ...[
        const SizedBox(width: 8),
        Flexible(child: Text(description!, style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText), overflow: TextOverflow.ellipsis)),
      ],
      if (trailing != null) ...[
        const SizedBox(width: 8),
        Text(trailing!, style: theme.labelSmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText.withValues(alpha: 0.6))),
      ],
    ]);
  }
}

/// Dropdown matching the machine-card style on the new-session screen:
/// primaryBackground card, 16-radius corners, source-sans 16pt items.
///
/// [moreItems] are listed after [items] under a [moreLabel] row that opens
/// them in place (a model list's "More models"); it starts open when the
/// selected value is one of them, so its row is never out of sight.
class _StyledDropdown<T> extends StatelessWidget {
  const _StyledDropdown({required this.value, required this.items, required this.onChanged, this.moreItems = const [], this.moreLabel});
  final T? value;
  final List<DropdownMenuItem<T>> items;
  final ValueChanged<T?> onChanged;
  final List<DropdownMenuItem<T>> moreItems;
  final String? moreLabel;

  // Fixed item height + known menu top padding lets us compute the offset that
  // lands the selected item directly on top of the trigger (spinner behavior).
  static const double _itemHeight = 48.0; // kMinInteractiveDimension
  static const double _headerHeight = 32.0;
  static const double _dividerHeight = 16.0;
  static const double _moreRowHeight = 40.0;
  static const double _menuPaddingTop = 8.0; // kMaterialListPadding.top
  static const AnimationStyle _menuAnimation = AnimationStyle(
    duration: Duration(milliseconds: 240),
    reverseDuration: Duration(milliseconds: 200),
    curve: Curves.easeOutCubic,
    reverseCurve: Curves.easeInCubic,
  );

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final itemStyle = theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 16.0);
    final selectedIndex = items.indexWhere((i) => i.value == value);
    final moreIndex = selectedIndex >= 0 ? -1 : moreItems.indexWhere((i) => i.value == value);
    final selected = selectedIndex >= 0 ? items[selectedIndex] : (moreIndex >= 0 ? moreItems[moreIndex] : null);
    final hasMore = moreItems.isNotEmpty && moreLabel != null;
    // A disabled item is a group header (the saved-agent sections), or a
    // divider when its child is empty; both are shorter than an option row.
    bool isDivider(DropdownMenuItem<T> item) =>
        !item.enabled && item.child is SizedBox;
    double heightOf(DropdownMenuItem<T> item) => item.enabled
        ? _itemHeight
        : (isDivider(item) ? _dividerHeight : _headerHeight);
    // Anchor over the trigger and shift up by (the rows above the selected one + menu top padding)
    // so the selected row replaces the trigger in place — no "appear-then-reposition" jump.
    // Flutter's _fitInsideScreen still nudges the menu if it would clip; that's an acceptable fallback.
    final double rowsAbove = selectedIndex >= 0
        ? items.take(selectedIndex).fold<double>(0, (sum, i) => sum + heightOf(i))
        : (moreIndex >= 0 && hasMore ? items.fold<double>(0, (sum, i) => sum + heightOf(i)) + _moreRowHeight + moreIndex * _itemHeight : -_menuPaddingTop);
    final selectedOffset = -(rowsAbove + _menuPaddingTop);
    final headerStyle = theme.labelSmall.override(
      font: GoogleFonts.sourceSans3(),
      fontSize: 13.0,
      color: theme.secondaryText,
    );
    // PopupMenuButton (not DropdownButtonFormField) so we can put a border on the popup PANEL via `shape`.
    // LayoutBuilder measures the trigger width so the popup panel matches it exactly.
    return LayoutBuilder(builder: (context, constraints) {
      final triggerWidth = constraints.maxWidth;
      return PopupMenuButton<T>(
        initialValue: selected?.value,
        color: theme.primaryBackground,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16.0),
          side: BorderSide(color: theme.secondaryText.withValues(alpha: 0.25), width: 0.75),
        ),
        constraints: BoxConstraints.tightFor(width: triggerWidth),
        position: PopupMenuPosition.over,
        offset: Offset(0, selectedOffset),
        popUpAnimationStyle: _menuAnimation,
        itemBuilder: (context) => [
          ...items.map<PopupMenuEntry<T>>((item) {
            if (isDivider(item)) return const PopupMenuDivider(height: _dividerHeight);
            return PopupMenuItem<T>(
              value: item.value,
              enabled: item.enabled,
              height: heightOf(item),
              child: DefaultTextStyle(
                style: item.enabled ? itemStyle : headerStyle,
                child: item.child,
              ),
            );
          }),
          if (hasMore)
            _MoreItemsEntry<T>(
              label: moreLabel!,
              items: moreItems,
              selected: value,
              initiallyOpen: moreIndex >= 0,
              itemStyle: itemStyle,
              labelStyle: headerStyle,
            ),
        ],
        onSelected: onChanged,
        child: Container(
          decoration: BoxDecoration(
            color: theme.primaryBackground,
            borderRadius: BorderRadius.circular(16.0),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 14.0),
          child: DefaultTextStyle(
            style: itemStyle,
            child: Row(children: [
              Expanded(child: selected?.child ?? const SizedBox.shrink()),
              Icon(Icons.keyboard_arrow_down_rounded, color: theme.secondaryText, size: 24.0),
            ]),
          ),
        ),
      );
    });
  }
}

/// The "More models" row of a model menu and the models under it. Tapping
/// the row opens or closes them in place, keeping the menu open (it reveals
/// rows, it doesn't pick one); tapping a model picks it like any menu item.
class _MoreItemsEntry<T> extends PopupMenuEntry<T> {
  const _MoreItemsEntry({
    required this.label,
    required this.items,
    required this.selected,
    required this.initiallyOpen,
    required this.itemStyle,
    required this.labelStyle,
  });
  final String label;
  final List<DropdownMenuItem<T>> items;
  final T? selected;
  final bool initiallyOpen;
  final TextStyle itemStyle;
  final TextStyle labelStyle;

  @override
  double get height => _StyledDropdown._moreRowHeight + (initiallyOpen ? items.length * _StyledDropdown._itemHeight : 0.0);

  // The selected row inside is highlighted here, not the whole group.
  @override
  bool represents(T? value) => false;

  @override
  State<_MoreItemsEntry<T>> createState() => _MoreItemsEntryState<T>();
}

class _MoreItemsEntryState<T> extends State<_MoreItemsEntry<T>> {
  late bool _open = widget.initiallyOpen;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    // Same inset as a PopupMenuItem in the ambient Material version.
    final padding = EdgeInsets.symmetric(horizontal: Theme.of(context).useMaterial3 ? 12.0 : 16.0);
    return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      InkWell(
        onTap: () => setState(() => _open = !_open),
        child: Container(
          height: _StyledDropdown._moreRowHeight,
          padding: padding,
          child: Row(children: [
            Expanded(child: Text(widget.label, style: widget.labelStyle)),
            Icon(_open ? Icons.keyboard_arrow_down_rounded : Icons.chevron_right_rounded, size: 18.0, color: theme.secondaryText),
          ]),
        ),
      ),
      if (_open)
        for (final item in widget.items)
          ColoredBox(
            color: item.value == widget.selected ? Theme.of(context).highlightColor : Colors.transparent,
            child: InkWell(
              onTap: () => Navigator.of(context).pop<T>(item.value),
              child: Container(
                height: _StyledDropdown._itemHeight,
                alignment: AlignmentDirectional.centerStart,
                padding: padding,
                child: DefaultTextStyle(style: widget.itemStyle, child: item.child),
              ),
            ),
          ),
    ]);
  }
}
