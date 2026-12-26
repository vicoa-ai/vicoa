/// Per-agent catalog + session-config types backing the new-session sheet.
///
/// Mirrors `plans/new-session-model-selection.md` §3.3, §4.1, §7.1. The
/// baked-in fallback at the bottom of this file is the source of truth when
/// `/api/v1/agent-catalog` is unreachable on cold start.
library;

import 'dart:convert';

import 'package:collection/collection.dart';

import '/flutter_flow/app_locale.dart';
import 'agent_model_choices.dart';

export 'agent_model_choices.dart';

/// Capitalize the first character — used as a label fallback when a catalog
/// entry omits the `label` field. Keeps the rest of the id untouched so we
/// don't fight camelCase-vs-hyphenation edge cases ("acceptEdits" → "AcceptEdits").
String _labelFallback(String id) => id.isEmpty ? id : '${id[0].toUpperCase()}${id.substring(1)}';

/// A display label for an agent id the catalog has never heard of.
///
/// User-defined providers (`agents.providers` in `~/.vicoa/config.json`) exist
/// only on the user's own machine, so the catalog shipped with this build
/// cannot describe them — that is the point of the feature. The daemon reports
/// them in `available_agents`; this makes a readable label out of the id, which
/// is all we have. `kimi-work` -> `Kimi Work`. Mirrors `customAgentLabel` in
/// `apps/web/lib/agent-catalog.ts`.
String customAgentLabel(String agentId) => agentId
    .split('-')
    .where((part) => part.isNotEmpty)
    .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
    .join(' ');

/// Per-agent permission_mode / thinking_effort / reasoning_effort / opencode mode entries.
///
/// `optIn: true` marks an entry as model-specific — only visible when the
/// active model's per-model array explicitly opts in by id. Entries without
/// the flag are "common" and shown for every model.
class CatalogEnumEntry {
  CatalogEnumEntry({required this.id, required this.label, this.isDefault = false, this.optIn = false, this.description});
  final String id;
  final String label;
  final bool isDefault;
  final bool optIn;
  final String? description;

  factory CatalogEnumEntry.fromJson(Map<String, dynamic> json) => CatalogEnumEntry(
        id: json['id'] as String,
        label: (json['label'] as String?) ?? _labelFallback(json['id'] as String),
        isDefault: json['is_default'] as bool? ?? false,
        optIn: json['opt_in'] as bool? ?? false,
        description: json['description'] as String?,
      );
}

class CatalogModel {
  CatalogModel({
    required this.id,
    required this.label,
    this.description,
    this.isDefault = false,
    this.thinkingEfforts,
    this.permissionModes,
    this.defaultThinkingEffort,
    this.efforts,
    this.defaultEffort,
    this.more = false,
    this.hidden = false,
    this.family,
    this.familyLabel,
    this.effort,
  });
  final String id;
  final String label;
  final String? description;
  final bool isDefault;
  /// Per-model opt-ins over the agent-level `thinkingEfforts` (entries tagged
  /// `opt_in`). No catalog model sets it today.
  final List<String>? thinkingEfforts;
  /// Per-model filter over agent-level `permissionModes`. Same shape as
  /// `thinkingEfforts`. No Claude model sets it: `auto` is deliberately common,
  /// not opt-in, so a model this build's catalog predates still offers it.
  final List<String>? permissionModes;
  /// Override the agent-level `is_default` effort for this model. No catalog
  /// model sets it: Claude models start on the agent-level `high`, moved to
  /// the nearest effort the model takes (see [defaultEffortFor]).
  final String? defaultThinkingEffort;

  // What the machine's CLI reported about this model (backend
  // `protocol/agent_models.py`, via [CachedAgentEntry]); unset on the static
  // catalog's entries.

  /// The efforts this model takes, in the agent's order. Null = unknown (the
  /// agent-level list applies); empty = the model has no effort setting.
  final List<String>? efforts;
  /// The effort the agent itself starts this model on.
  final String? defaultEffort;
  /// An older version, or one the agent hides (the daemon lists these after
  /// the rest of their kind).
  final bool more;
  /// The agent hides it from its own picker (always [more] too; listed last).
  final bool hidden;
  /// For ids that carry their effort (`gemini-3.8-flash-high`): the model
  /// without it, and that model's label.
  final String? family;
  final String? familyLabel;
  /// The effort this id stands for, within its [family].
  final String? effort;

  factory CatalogModel.fromJson(Map<String, dynamic> json) => CatalogModel(
        id: json['id'] as String,
        label: (json['label'] as String?) ?? _labelFallback(json['id'] as String),
        description: json['description'] as String?,
        isDefault: json['is_default'] as bool? ?? false,
        thinkingEfforts: (json['thinking_efforts'] as List?)?.map((e) => e as String).toList(),
        permissionModes: (json['permission_modes'] as List?)?.map((e) => e as String).toList(),
        defaultThinkingEffort: json['default_thinking_effort'] as String?,
        efforts: (json['efforts'] as List?)?.whereType<String>().toList(),
        defaultEffort: json['default_effort'] as String?,
        more: json['more'] == true,
        hidden: json['hidden'] == true,
        family: json['family'] as String?,
        familyLabel: json['family_label'] as String?,
        effort: json['effort'] as String?,
      );
}

class CatalogAgent {
  CatalogAgent({
    required this.id,
    required this.label,
    required this.models,
    required this.thinkingEfforts,
    required this.reasoningEfforts,
    required this.permissionModes,
    required this.modes,
    this.supportsSteer = false,
    this.livePermissionModes = false,
  });

  final String id;
  final String label;
  /// Null when this agent has no model selector (OpenCode in v1).
  final List<CatalogModel>? models;
  final List<CatalogEnumEntry> thinkingEfforts;
  final List<CatalogEnumEntry> reasoningEfforts;
  final List<CatalogEnumEntry> permissionModes;
  /// OpenCode-only `build|plan`.
  final List<CatalogEnumEntry> modes;
  /// The wrapper can deliver a queued message into the *running* turn (the
  /// queue sheet's Steer action). Codex (`turn/steer`), Claude Code (streaming
  /// stdin, picked up at the next tool boundary) and pi/omp (`steer` RPC);
  /// false for ACP agents and OpenCode, which only queue. Mirrors
  /// `supports_steer` in the web's agent-catalog.ts.
  final bool supportsSteer;

  /// The modes differ per machine: what one reports replaces [permissionModes]
  /// (whose opt-in entries are those an older daemon doesn't take). Codex only.
  final bool livePermissionModes;

  /// This agent with its model list and/or permission modes replaced.
  CatalogAgent copyWith({List<CatalogModel>? models, List<CatalogEnumEntry>? permissionModes}) => CatalogAgent(
        id: id,
        label: label,
        models: models ?? this.models,
        thinkingEfforts: thinkingEfforts,
        reasoningEfforts: reasoningEfforts,
        permissionModes: permissionModes ?? this.permissionModes,
        modes: modes,
        supportsSteer: supportsSteer,
        livePermissionModes: livePermissionModes,
      );

  factory CatalogAgent.fromJson(Map<String, dynamic> json) => CatalogAgent(
        id: json['id'] as String,
        label: (json['label'] as String?) ?? (json['id'] as String),
        supportsSteer: json['supports_steer'] == true,
        livePermissionModes: json['live_permission_modes'] == true,
        models: (json['models'] as List?)?.map((m) => CatalogModel.fromJson(Map<String, dynamic>.from(m as Map))).toList(),
        thinkingEfforts: ((json['thinking_efforts'] as List?) ?? const []).map((e) => CatalogEnumEntry.fromJson(Map<String, dynamic>.from(e as Map))).toList(),
        reasoningEfforts: ((json['reasoning_efforts'] as List?) ?? const []).map((e) => CatalogEnumEntry.fromJson(Map<String, dynamic>.from(e as Map))).toList(),
        permissionModes: ((json['permission_modes'] as List?) ?? const []).map((e) => CatalogEnumEntry.fromJson(Map<String, dynamic>.from(e as Map))).toList(),
        modes: ((json['modes'] as List?) ?? const []).map((e) => CatalogEnumEntry.fromJson(Map<String, dynamic>.from(e as Map))).toList(),
      );
}

class AgentCatalog {
  AgentCatalog({required this.version, required this.minCliVersion, required this.minClientVersion, required this.agents});
  final String version;
  final String minCliVersion;
  final String minClientVersion;
  final List<CatalogAgent> agents;

  CatalogAgent? agentById(String id) {
    for (final a in agents) {
      if (a.id == id) return a;
    }
    return null;
  }

  factory AgentCatalog.fromJson(Map<String, dynamic> json) => AgentCatalog(
        version: (json['version'] as String?) ?? '',
        minCliVersion: (json['min_cli_version'] as String?) ?? '0.0.0',
        minClientVersion: (json['min_client_version'] as String?) ?? '0.0.0',
        agents: ((json['agents'] as List?) ?? const []).map((a) => CatalogAgent.fromJson(Map<String, dynamic>.from(a as Map))).toList(),
      );
}

/// Per-agent selected config. Discriminated by [agent].
/// Persisted to FFAppState as JSON; see also api_spawn_session_ws metadata builder.
class SessionConfig {
  SessionConfig({required this.agent, this.model, this.thinkingEffort, this.reasoningEffort, this.permissionMode, this.opencodeMode});
  final String agent; // a catalog agent id, or a provider id only a machine knows
  final String? model;
  final String? thinkingEffort; // every agent with an effort setting except Codex (see [usesReasoningEffort])
  final String? reasoningEffort; // codex
  final String? permissionMode; // claude / codex / pi family / ACP agents
  final String? opencodeMode; // opencode `build|plan`

  /// The effort, in whichever field this agent carries it.
  String? get effort => usesReasoningEffort(agent) ? reasoningEffort : thinkingEffort;

  /// `{...this, ...patch}`: each field given replaces this one's, and an empty
  /// string clears it (the "Default" effort, which sends none and leaves the
  /// model on its own). [effort] goes to whichever field this agent uses.
  ///
  /// A picker stores what the user picked this way rather than a reconciled
  /// config, so a model only another machine's list has (or one still
  /// loading) is not replaced by a fallback.
  SessionConfig merged({String? model, String? effort, String? permissionMode, String? opencodeMode}) {
    String? pick(String? patch, String? current) => patch == null ? current : (patch.isEmpty ? null : patch);
    final reasoning = usesReasoningEffort(agent);
    return SessionConfig(
      agent: agent,
      model: pick(model, this.model),
      thinkingEffort: reasoning ? thinkingEffort : pick(effort, thinkingEffort),
      reasoningEffort: reasoning ? pick(effort, reasoningEffort) : reasoningEffort,
      permissionMode: pick(permissionMode, this.permissionMode),
      opencodeMode: pick(opencodeMode, this.opencodeMode),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'agent': agent,
        if (model != null) 'model': model,
        if (thinkingEffort != null) 'thinking_effort': thinkingEffort,
        if (reasoningEffort != null) 'reasoning_effort': reasoningEffort,
        if (permissionMode != null) 'permission_mode': permissionMode,
        if (opencodeMode != null) 'opencode_mode': opencodeMode,
      };

  factory SessionConfig.fromJson(Map<String, dynamic> json) => SessionConfig(
        agent: (json['agent'] as String?) ?? 'claude',
        model: json['model'] as String?,
        thinkingEffort: json['thinking_effort'] as String?,
        reasoningEffort: json['reasoning_effort'] as String?,
        permissionMode: json['permission_mode'] as String?,
        opencodeMode: json['opencode_mode'] as String? ?? json['mode'] as String?,
      );

  /// Build the daemon-bound `metadata` payload (plan §3.6 wire format).
  /// Dual-writes `enable_thinking` for old daemons when thinking_effort is set.
  Map<String, dynamic> toSpawnMetadata({String? prompt}) {
    final m = <String, dynamic>{};
    if (prompt != null) m['prompt'] = prompt;
    if (agent == 'claude') {
      if (model != null) m['model'] = model;
      if (thinkingEffort != null) {
        m['thinking_effort'] = thinkingEffort;
        // Dual-write for old daemons (plan §3.6): off → disabled; everything
        // else → enabled. Old daemons ignore thinking_effort and use this.
        m['enable_thinking'] = thinkingEffort != 'off';
      }
      if (permissionMode != null) m['permission_mode'] = permissionMode;
    } else if (agent == 'codex') {
      if (model != null) m['model'] = model;
      if (reasoningEffort != null) m['reasoning_effort'] = reasoningEffort;
      if (permissionMode != null) m['permission_mode'] = permissionMode;
    } else if (agent == 'omp' || agent == 'pi') {
      // Pi family (native RPC, not ACP): model + thinking effort + (omp only)
      // permission mode. No legacy `enable_thinking` to dual-write.
      // `default`/`auto` means "keep the agent's own configured model".
      if (model != null && !isDeferModelId(model)) {
        m['model'] = model;
      }
      if (thinkingEffort != null) m['thinking_effort'] = thinkingEffort;
      if (permissionMode != null) m['permission_mode'] = permissionMode;
    } else if (agent == 'opencode') {
      if (opencodeMode != null) m['agent_mode'] = opencodeMode;
      // `default`/`auto` = keep OpenCode's own configured model (don't force
      // one); anything else is an explicit provider/model the user picked.
      if (model != null && !isDeferModelId(model)) m['model'] = model;
      // A model variant; unset keeps the model's own.
      if (thinkingEffort != null) m['thinking_effort'] = thinkingEffort;
    } else {
      // Generic ACP agents (cursor/gemini/copilot/kimi/hermes and any
      // catalog-added or synthesized one) and Antigravity: model, effort and
      // permission_mode pass through; the wrapper applies them best-effort
      // against the agent's live ACP session state. `default`/`auto` is the
      // "keep the agent's own model" sentinel and is not sent (the wrapper
      // would skip it anyway).
      if (model != null && !isDeferModelId(model)) m['model'] = model;
      if (permissionMode != null) m['permission_mode'] = permissionMode;
      // The agent's thought_level option, where it has one; Antigravity's
      // effort is part of the model id and never set here.
      if (thinkingEffort != null) m['thinking_effort'] = thinkingEffort;
    }
    return m;
  }

  /// Default config for [agentId], sourced from `is_default` in the catalog
  /// (and, once a machine's lists are merged in, from what its CLI reported).
  static SessionConfig defaultsFor(AgentCatalog catalog, String agentId) {
    if (catalog.agentById(agentId) == null) return SessionConfig(agent: agentId);
    return SessionConfig(agent: agentId).reconcileAgainst(catalog);
  }

  /// Reconcile a stored config against the live catalog: stale values fall
  /// back to catalog defaults (plan §3.5 step 3). Returns a new SessionConfig,
  /// never mutates. The result is what a picker shows and a spawn sends;
  /// callers keep storing what the user picked, so a list that changes back
  /// brings the choice back with it.
  ///
  /// [keepUnlistedModel] keeps a model the list doesn't name, with the effort
  /// stored for it: for a machine's list that hasn't loaded yet (the
  /// remembered choice may well be on it), and for a running session's gear,
  /// which shows what the session runs even when no list names it. The same
  /// goes for a permission mode of an agent whose modes the machine reports.
  SessionConfig reconcileAgainst(AgentCatalog catalog, {bool keepUnlistedModel = false}) {
    final agent = catalog.agentById(this.agent);
    if (agent == null) {
      return keepUnlistedModel ? merged() : SessionConfig(agent: this.agent);
    }

    bool inEnum(List<CatalogEnumEntry> entries, String? v) => v != null && entries.any((e) => e.id == v);
    String? defaultEnum(List<CatalogEnumEntry> entries) {
      for (final e in entries) {
        if (e.isDefault) return e.id;
      }
      return entries.isNotEmpty ? entries.first.id : null;
    }

    String? nextModel = model;
    CatalogModel? modelDef;
    final models = agent.models;
    if (models != null && models.isNotEmpty) {
      modelDef = models.firstWhereOrNull((m) => m.id == nextModel);
      if (modelDef == null && !(keepUnlistedModel && nextModel != null)) {
        modelDef = models.firstWhereOrNull((m) => m.isDefault) ?? models.first;
        nextModel = modelDef.id;
      }
    } else {
      nextModel = null;
    }

    // Effort: the stored one while the model takes it, else the model's
    // default. An unlisted model kept as is keeps its effort too.
    final storedEffort = effort;
    String? nextEffort;
    if (keepUnlistedModel && modelDef == null && storedEffort != null) {
      nextEffort = storedEffort;
    } else if (storedEffort != null && effortChoices(agent, modelDef).any((e) => e.id == storedEffort)) {
      nextEffort = storedEffort;
    } else {
      nextEffort = defaultEffortFor(agent, modelDef);
    }

    // Per-model filter helper — keeps every "common" entry (opt_in=false)
    // PLUS any opt-in entries the model's per-model array names. Mirrors
    // the additive shape: agent-level is the basic set + label registry;
    // per-model arrays add extras.
    String? pickWithModelFilter(List<CatalogEnumEntry> entries, List<String>? optIns, String? current) {
      if (entries.isEmpty) return null;
      final visible = entries.where((e) => !e.optIn || (optIns?.contains(e.id) ?? false)).toList();
      if (visible.isEmpty) return defaultEnum(entries);
      if (current != null && visible.any((e) => e.id == current)) return current;
      return visible.firstWhere((e) => e.isDefault, orElse: () => visible.first).id;
    }

    final reasoning = usesReasoningEffort(agent.id);
    return SessionConfig(
      agent: this.agent,
      model: nextModel,
      thinkingEffort: reasoning ? null : nextEffort,
      reasoningEffort: reasoning ? nextEffort : null,
      permissionMode: keepUnlistedModel && agent.livePermissionModes && permissionMode != null ? permissionMode : pickWithModelFilter(agent.permissionModes, modelDef?.permissionModes, permissionMode),
      opencodeMode: agent.modes.isEmpty ? null : (inEnum(agent.modes, opencodeMode) ? opencodeMode : defaultEnum(agent.modes)),
    );
  }
}

/// A Codex permission profile the user defined, as a mode id (backend `protocol/codex_modes.py`).
const _profileModePrefix = 'profile:';

String permissionModeLabel(CatalogAgent? agent, String modeId) {
  final listed = agent?.permissionModes.firstWhereOrNull((e) => e.id == modeId);
  if (listed != null) return listed.label;
  return modeId.startsWith(_profileModePrefix) ? modeId.substring(_profileModePrefix.length) : modeId;
}

/// What a model picker reconciles against: [catalog] with a machine's lists
/// merged in, and whether those lists are final. Until they are (still
/// loading, or the machine is re-reading its agent CLIs), a remembered model
/// the catalog doesn't name is kept rather than swapped for the default.
class PickerLists {
  const PickerLists(this.catalog, {this.settled = true});
  final AgentCatalog catalog;
  final bool settled;
}

/// Two-row breakdown of a SessionConfig for the new-session card. Row 1 is
/// the agent + model (identity); row 2 is the "permission / effort" group
/// so a tall card stays legible without one runaway truncation.
List<List<String>> sessionConfigSummaryRows(AgentCatalog catalog, SessionConfig config) {
  final agent = catalog.agentById(config.agent);
  final row1 = <String>[agent?.label ?? config.agent];
  if (config.model != null && agent?.models != null) {
    final m = agent!.models!.firstWhere(
      (m) => m.id == config.model,
      orElse: () => CatalogModel(id: config.model!, label: config.model!),
    );
    row1.add(m.label);
  }

  final row2 = <String>[];
  if (config.permissionMode != null && agent?.permissionModes.isNotEmpty == true) {
    row2.add(permissionModeLabel(agent, config.permissionMode!));
  }
  final effort = config.effort;
  if (effort != null) {
    final label = effortLabel(effort, agent);
    row2.add(switch (config.agent) {
      'codex' => tr().agentCatalogReasoningLabel(label),
      'claude' => tr().agentCatalogThinkingLabel(label),
      _ => tr().agentCatalogEffortLabel(label),
    });
  }
  if (config.agent == 'opencode' && config.opencodeMode != null && agent?.modes.isNotEmpty == true) {
    final m = agent!.modes.firstWhere(
      (e) => e.id == config.opencodeMode,
      orElse: () => CatalogEnumEntry(id: config.opencodeMode!, label: config.opencodeMode!),
    );
    row2.add(m.label);
  }

  return [row1, if (row2.isNotEmpty) row2];
}

/// Hydrate the SessionConfig the chat-header gear-icon pill should show.
///
/// Prefers the canonical spawn-time snapshot persisted on the row
/// (`instanceData['session_config']`) — this surfaces model + thinking/
/// reasoning effort, which the live pill state doesn't track. Falls back
/// to whatever the live state currently is (permission/opencode mode kept
/// up to date mid-chat by `_hydrateControlSettingsFromMessages`) when the
/// column is null — legacy sessions spawned before the column existed.
///
/// Does NOT call `reconcileAgainst(catalog)` because that synthesizes
/// catalog defaults for missing fields — e.g., a session that's running
/// on `default` permission_mode but whose row hasn't yet been PATCHed
/// would be shown as `acceptEdits` (the catalog's old default). For the
/// chat-header gear the truth source is what's stored or what the live
/// state reports; missing fields stay null so the pill renders nothing
/// rather than lying. The new-session picker still uses
/// `SessionConfig.defaultsFor` separately to populate defaults at spawn
/// time — that's the right place for the catalog default.
SessionConfig initialPillConfigFor({
  required Map<dynamic, dynamic>? instanceData,
  required AgentCatalog catalog,
  required String fallbackAgentId,
  required String? livePermissionMode,
  required String? liveOpencodeMode,
}) {
  final stored = instanceData?['session_config'];
  if (stored is Map) {
    final fromStored = SessionConfig.fromJson(Map<String, dynamic>.from(stored));
    return SessionConfig(
      // ALWAYS use the caller's agent (derived from instanceData['agent_type'])
      // — that's the authoritative source. The session_config column's agent
      // field is just a copy from spawn time and may be missing entirely on
      // a row whose first PATCH was a partial update (e.g. Rust bridge sending
      // {model: X} without an agent key) — SessionConfig.fromJson defaults
      // missing agent to 'claude', which would otherwise mis-render the
      // gear pill's dropdowns as Claude's models on a Codex session.
      agent: fallbackAgentId,
      model: fromStored.model,
      thinkingEffort: fromStored.thinkingEffort,
      reasoningEffort: fromStored.reasoningEffort,
      // Live state from the message-scan beats a stale stored value for
      // the mid-chat-editable dimensions (permission/opencode mode), and
      // beats null when the row hasn't been PATCHed yet.
      permissionMode: fromStored.permissionMode ?? livePermissionMode,
      opencodeMode: fromStored.opencodeMode ?? liveOpencodeMode,
    );
  }
  return SessionConfig(
    agent: fallbackAgentId,
    permissionMode: livePermissionMode,
    opencodeMode: liveOpencodeMode,
  );
}

/// Human-readable chip label: "Claude · Sonnet 4.6 · Accept Edits".
String sessionConfigSummary(AgentCatalog catalog, SessionConfig config) {
  final agent = catalog.agentById(config.agent);
  final parts = <String>[];
  parts.add(agent?.label ?? config.agent);

  if (config.model != null && agent?.models != null) {
    final m = agent!.models!.firstWhere(
      (m) => m.id == config.model,
      orElse: () => CatalogModel(id: config.model!, label: config.model!),
    );
    parts.add(m.label);
  }

  if (config.agent == 'opencode' && config.opencodeMode != null) {
    final mode = agent!.modes.firstWhere((e) => e.id == config.opencodeMode, orElse: () => CatalogEnumEntry(id: config.opencodeMode!, label: config.opencodeMode!));
    parts.add(mode.label);
  } else if (config.permissionMode != null && agent?.permissionModes.isNotEmpty == true) {
    parts.add(permissionModeLabel(agent, config.permissionMode!));
  }

  return parts.join(' · ');
}

/// Baked-in fallback used at cold start when the catalog endpoint is
/// unreachable. Keep in sync with `backend/src/protocol/agent_catalog.py`.
/// Refresh process and upstream slug discovery: docs/agents/agent-catalog.md.
///
/// Its model lists only stand in for a machine that hasn't reported its own
/// (see [catalogWithCachedModels]). No Claude model carries
/// `default_thinking_effort`: every one starts on the agent-level `high`,
/// moved to the nearest effort the machine's CLI says the model takes.
///
/// **Never delete a model entry, even after upstream retires it.** Spawn-time
/// `session_config` rows persisted on `agent_instances` reference model ids
/// forever (plan plans/session-config-storage.md §3.5). The chat-header pill
/// resolves model labels through this catalog — deleting an entry degrades
/// old-session display to a raw id like `claude-opus-4-7`. When a model is
/// retired, add `deprecated: true` (future field) so the new-session picker
/// hides it while the header label resolution keeps working. No model needs
/// the flag today; this comment is the rule.
const String _agentCatalogFallbackJson = r'''
{
  "version": "2026-12-11-1",
  "min_cli_version": "1.20.0",
  "min_client_version": "0.42.0",
  "agents": [
    {
      "id": "claude",
      "label": "Claude Code",
      "supports_steer": true,
      "models": [
        {"id": "claude-fable-5-2", "label": "Fable 5.2"},
        {"id": "claude-fable-5", "label": "Fable 5"},
        {"id": "claude-opus-5-5", "label": "Opus 5.5"},
        {"id": "claude-sonnet-5-5", "label": "Sonnet 5.5"},
        {"id": "claude-haiku-5-5", "label": "Haiku 5.5"},
        {"id": "claude-opus-5", "label": "Opus 5"},
        {"id": "claude-opus-4-8", "label": "Opus 4.8"},
        {"id": "claude-opus-4-7", "label": "Opus 4.7"},
        {"id": "claude-opus-4-6", "label": "Opus 4.6"},
        {"id": "claude-opus-4-6[1m]", "label": "Opus 4.6 1M"},
        {"id": "claude-sonnet-5", "label": "Sonnet 5", "is_default": true},
        {"id": "claude-sonnet-4-6", "label": "Sonnet 4.6"},
        {"id": "claude-sonnet-4-6[1m]", "label": "Sonnet 4.6 1M"},
        {"id": "claude-haiku-4-5", "label": "Haiku 4.5"}
      ],
      "thinking_efforts": [
        {"id": "max", "label": "Max"},
        {"id": "xhigh", "label": "Extra High"},
        {"id": "high", "label": "High", "is_default": true},
        {"id": "medium", "label": "Medium"},
        {"id": "low", "label": "Low"},
        {"id": "off", "label": "Off"}
      ],
      "permission_modes": [
        {"id": "default", "label": "Default"},
        {"id": "auto", "label": "Auto mode", "is_default": true},
        {"id": "acceptEdits", "label": "Accept Edits"},
        {"id": "plan", "label": "Plan"},
        {"id": "bypassPermissions", "label": "Skip permissions (Yolo)"}
      ]
    },
    {
      "id": "codex",
      "label": "Codex",
      "supports_steer": true,
      "models": [
        {"id": "gpt-5.5", "label": "GPT-5.5", "is_default": true},
        {"id": "gpt-6.2-sol", "label": "GPT-6.2-Sol"},
        {"id": "gpt-6.2-astra", "label": "GPT-6.2-Astra"},
        {"id": "gpt-6.1-terra", "label": "GPT-6.1 Terra"},
        {"id": "gpt-6-luna", "label": "GPT-6-Luna"},
        {"id": "gpt-5.6-sol", "label": "GPT-5.6-Sol"},
        {"id": "gpt-5.6-terra", "label": "GPT-5.6-Terra"},
        {"id": "gpt-5.6-luna", "label": "GPT-5.6-Luna"}
      ],
      "reasoning_efforts": [
        {"id": "low", "label": "Low"},
        {"id": "medium", "label": "Medium", "is_default": true},
        {"id": "high", "label": "High"},
        {"id": "xhigh", "label": "Extra High"}
      ],
      "live_permission_modes": true,
      "permission_modes": [
        {"id": "default", "label": "Default", "is_default": true},
        {"id": "ask", "label": "Ask for approval", "opt_in": true},
        {"id": "auto", "label": "Approve for me", "opt_in": true},
        {"id": "bypassPermissions", "label": "Full Access"},
        {"id": "readOnly", "label": "Read Only", "opt_in": true}
      ]
    },
    {
      "id": "opencode",
      "label": "OpenCode",
      "models": [
        {"id": "default", "label": "Default", "is_default": true},
        {"id": "opencode/big-pickle", "label": "OpenCode Zen - big-pickle"}
      ],
      "modes": [
        {"id": "build", "label": "Build", "is_default": true},
        {"id": "plan", "label": "Plan"}
      ]
    },
    {
      "id": "omp",
      "label": "Oh My Pi",
      "supports_steer": true,
      "models": [
        {"id": "default", "label": "Default", "is_default": true}
      ],
      "thinking_efforts": [
        {"id": "max", "label": "Max"},
        {"id": "xhigh", "label": "Extra High"},
        {"id": "high", "label": "High"},
        {"id": "medium", "label": "Medium", "is_default": true},
        {"id": "low", "label": "Low"},
        {"id": "off", "label": "Off"}
      ],
      "permission_modes": [
        {"id": "default", "label": "Always Ask", "is_default": true},
        {"id": "acceptEdits", "label": "Write Approval"},
        {"id": "bypassPermissions", "label": "Skip permissions (Yolo)"}
      ]
    },
    {
      "id": "pi",
      "label": "Pi",
      "supports_steer": true,
      "models": [
        {"id": "default", "label": "Default", "is_default": true}
      ],
      "thinking_efforts": [
        {"id": "max", "label": "Max"},
        {"id": "xhigh", "label": "Extra High"},
        {"id": "high", "label": "High"},
        {"id": "medium", "label": "Medium", "is_default": true},
        {"id": "low", "label": "Low"},
        {"id": "off", "label": "Off"}
      ]
    },
    {
      "id": "antigravity",
      "label": "Antigravity",
      "models": [
        {"id": "default", "label": "Default", "is_default": true},
        {"id": "gemini-3.8-flash-high", "label": "Gemini 3.8 Flash (High)"},
        {"id": "gemini-3.8-flash-medium", "label": "Gemini 3.8 Flash (Medium)"},
        {"id": "gemini-3.8-flash-low", "label": "Gemini 3.8 Flash (Low)"},
        {"id": "gemini-3.7-flash-high", "label": "Gemini 3.7 Flash (High)"},
        {"id": "gemini-3.7-flash-medium", "label": "Gemini 3.7 Flash (Medium)"},
        {"id": "gemini-3.7-flash-low", "label": "Gemini 3.7 Flash (Low)"},
        {"id": "gemini-3.6-flash-high", "label": "Gemini 3.6 Flash (High)"},
        {"id": "gemini-3.6-flash-medium", "label": "Gemini 3.6 Flash (Medium)"},
        {"id": "gemini-3.6-flash-low", "label": "Gemini 3.6 Flash (Low)"},
        {"id": "gemini-3.1-pro-high", "label": "Gemini 3.1 Pro (High)"},
        {"id": "gemini-3.1-pro-low", "label": "Gemini 3.1 Pro (Low)"},
        {"id": "claude-sonnet-4-6", "label": "Claude Sonnet 4.6 (Thinking)"},
        {"id": "claude-opus-4-6-thinking", "label": "Claude Opus 4.6 (Thinking)"},
        {"id": "gpt-oss-120b-medium", "label": "GPT-OSS 120B (Medium)"}
      ],
      "permission_modes": [
        {"id": "default", "label": "Read only (auto-deny writes & commands)", "is_default": true},
        {"id": "acceptEdits", "label": "Write approval (auto-deny commands)"},
        {"id": "plan", "label": "Plan"},
        {"id": "bypassPermissions", "label": "Skip permissions (Yolo)"}
      ]
    },
    {
      "id": "cursor",
      "label": "Cursor",
      "models": [
        {"id": "auto", "label": "Default", "is_default": true},
        {"id": "composer-2.5", "label": "Composer 2.5"}
      ],
      "permission_modes": [
        {"id": "agent", "label": "Agent", "is_default": true},
        {"id": "plan", "label": "Plan"},
        {"id": "ask", "label": "Ask"}
      ]
    },
    {
      "id": "gemini",
      "label": "Gemini",
      "models": [
        {"id": "auto", "label": "Default", "is_default": true},
        {"id": "gemini-3.1-flash-lite", "label": "Gemini 3.1 Flash Lite"},
        {"id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro"},
        {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash"}
      ],
      "permission_modes": [
        {"id": "default", "label": "Default", "is_default": true},
        {"id": "autoEdit", "label": "Auto Edit"},
        {"id": "plan", "label": "Plan"},
        {"id": "yolo", "label": "Skip permissions (Yolo)"}
      ]
    },
    {
      "id": "copilot",
      "label": "Copilot",
      "models": [
        {"id": "default", "label": "Default", "is_default": true},
        {"id": "gpt-5-mini", "label": "GPT-5 mini"},
        {"id": "claude-haiku-4.5", "label": "Claude Haiku 4.5"}
      ]
    },
    {
      "id": "kimi",
      "label": "Kimi",
      "models": [
        {"id": "auto", "label": "Default", "is_default": true},
        {"id": "moonshot-ai/kimi-k2.5", "label": "Kimi K2.5"},
        {"id": "moonshot-ai/kimi-k2.6", "label": "Kimi K2.6"},
        {"id": "moonshot-ai/kimi-k2.7-code", "label": "Kimi K2.7 Code"}
      ]
    },
    {
      "id": "hermes",
      "label": "Hermes",
      "models": [
        {"id": "default", "label": "Provider default", "is_default": true}
      ]
    }
  ]
}
''';

/// Drop a trailing `(provider)` that an older daemon baked into a model label.
///
/// Daemons up to and including the 1.7.x line labelled Pi/Oh My Pi models
/// `"Claude Haiku 4.5 (anthropic)"`. The provider now rides in the muted id
/// shown beside the name, so that suffix reads as a stutter — and it outlives
/// the daemon that produced it, because labels are cached per machine and
/// pinned on running sessions' `session_config`.
///
/// Deliberately narrow: only a trailing parenthetical whose content is exactly
/// the id's own provider segment. Pi genuinely ships
/// `"Claude Haiku 4.5 (latest)"` — a real distinction between the moving alias
/// and the dated build — and that must survive untouched.
///
/// Mirrors `normalizeModelLabel` in the web's agent-catalog.ts.
String normalizeModelLabel(String id, String label) {
  final slash = id.indexOf('/');
  if (slash <= 0) return label;
  final suffix = ' (${id.substring(0, slash)})';
  return label.endsWith(suffix) ? label.substring(0, label.length - suffix.length) : label;
}

/// The raw model id, when the label alone doesn't identify the model.
///
/// Multi-provider agents (Pi, Oh My Pi, OpenCode, Kimi) advertise ids like
/// `anthropic/claude-haiku-4-5-20251001` under a friendly name like "Claude
/// Haiku 4.5", and one machine routinely offers several builds under one name —
/// so the label on its own cannot be picked from. Cursor does the same with
/// bracketed variants (`gpt-5.4[context=272k]`). Single-provider agents have
/// ids you can guess from the label, so showing them would be noise.
///
/// Rendered inline after the label (web) or after it on the same row
/// (mobile's _OptionRow). Mirrors `modelSublabel` in
/// the web's session-config-dropdown.tsx.
String? modelSublabel(String id, String label) {
  if (id.isEmpty || id == label) return null;
  if (!id.contains('/') && !id.contains('[')) return null;
  return id;
}

AgentCatalog agentCatalogFallback() => AgentCatalog.fromJson(json.decode(_agentCatalogFallbackJson) as Map<String, dynamic>);

/// An ACP agent's cached session modes as a `permissionModes` enum. The
/// agent's first advertised mode is its own default (what `session/new`
/// starts in), so it carries `isDefault`. Null when nothing is cached.
List<CatalogEnumEntry>? _cachedModesAsPermissionModes(List<Map<String, String>>? modes) {
  if (modes == null || modes.isEmpty) return null;
  return [
    for (var i = 0; i < modes.length; i++)
      CatalogEnumEntry(
        id: modes[i]['id']!,
        label: (modes[i]['label']?.isNotEmpty ?? false) ? modes[i]['label']! : modes[i]['id']!,
        isDefault: i == 0,
      ),
  ];
}

/// ACP agents may name a mode by its spec URL (`…/session-modes#plan`).
bool isPlanModeId(String id) => id == 'plan' || id.endsWith('#plan');

/// One entry of a machine's `machine_agent_models` row, or of a running
/// session's `available_models`: `{id, label}` plus whatever the agent's CLI
/// told the daemon (backend `protocol/agent_models.py`; the [CatalogModel]
/// fields of the same names). A daemon or session from before those facts
/// sends only id + label. Mirrors `CachedAgentEntry` in the web's
/// agent-catalog.ts.
class CachedAgentEntry {
  const CachedAgentEntry({
    required this.id,
    required this.label,
    this.efforts,
    this.defaultEffort,
    this.isDefault = false,
    this.more = false,
    this.hidden = false,
    this.family,
    this.familyLabel,
    this.effort,
  });
  final String id;
  final String label;
  final List<String>? efforts;
  final String? defaultEffort;
  final bool isDefault;
  final bool more;
  final bool hidden;
  final String? family;
  final String? familyLabel;
  final String? effort;

  /// One JSON entry, every fact type-checked (the row is JSON); null without
  /// an id.
  static CachedAgentEntry? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final rawId = raw['id'];
    if (rawId == null) return null;
    final id = rawId.toString();
    if (id.isEmpty) return null;
    String? text(String key) {
      final value = raw[key];
      return value is String ? value : null;
    }

    final efforts = raw['efforts'];
    return CachedAgentEntry(
      id: id,
      label: (raw['label'] ?? id).toString(),
      efforts: efforts is List ? efforts.whereType<String>().toList() : null,
      defaultEffort: text('default_effort'),
      isDefault: raw['is_default'] == true,
      more: raw['more'] == true,
      hidden: raw['hidden'] == true,
      family: text('family'),
      familyLabel: text('family_label'),
      effort: text('effort'),
    );
  }

  CachedAgentEntry copyWith({bool? isDefault}) => CachedAgentEntry(id: id, label: label, efforts: efforts, defaultEffort: defaultEffort, isDefault: isDefault ?? this.isDefault, more: more, hidden: hidden, family: family, familyLabel: familyLabel, effort: effort);

  /// Every usable entry of a JSON list, in order.
  static List<CachedAgentEntry> listFromJson(Object? raw) => raw is List ? raw.map(CachedAgentEntry.fromJson).whereType<CachedAgentEntry>().toList() : const [];
}

/// The "let the agent pick its own model" ids: never sent as a model.
bool isDeferModelId(String? id) => id == 'default' || id == 'auto';

/// The model [entry] describes, over what the catalog says of the same id
/// ([known], when it has heard of it): the machine's entry wins on what its
/// CLI reported (efforts, default, grouping), the catalog fills in what only
/// Vicoa knows (`permission_modes`, a description). When the CLI named its
/// own default ([liveDefault]), that one is the default.
CatalogModel _liveModel(CatalogModel? known, CachedAgentEntry entry, {required bool liveDefault}) {
  final label = normalizeModelLabel(entry.id, entry.label.isEmpty ? entry.id : entry.label);
  return CatalogModel(
    id: entry.id,
    label: (known != null && entry.label.isEmpty) ? known.label : label,
    description: known?.description,
    isDefault: liveDefault ? entry.isDefault : (known?.isDefault ?? false),
    thinkingEfforts: known?.thinkingEfforts,
    permissionModes: known?.permissionModes,
    defaultThinkingEffort: known?.defaultThinkingEffort,
    efforts: entry.efforts ?? known?.efforts,
    defaultEffort: entry.defaultEffort ?? known?.defaultEffort,
    more: entry.more || (known?.more ?? false),
    hidden: entry.hidden || (known?.hidden ?? false),
    family: entry.family ?? known?.family,
    familyLabel: entry.familyLabel ?? known?.familyLabel,
    effort: entry.effort ?? known?.effort,
  );
}

/// Return [base] with each agent's model list replaced by the machine's
/// lists when present (keyed by agent id), each entry carrying what the
/// agent's CLI reported about the model ([CachedAgentEntry]). Agents without
/// a list keep their static catalog defaults. A daemon lists the agents it
/// can ask without a session (Claude, Codex, the Pi family, Antigravity,
/// OpenCode) on its own; an ACP agent's list lands once one of its sessions
/// has run there, or a `provider-probe` filled it in.
///
/// When the CLI names its own default model, that one is the default: the
/// catalog's pick (a model this account may not even have) steps aside, and
/// is only listed if the machine has it. The catalog's "let the agent pick"
/// sentinel (`default`/`auto`, see [isDeferModelId]) stays on top while the
/// CLI names no default, so a stored default still matches an entry and the
/// spawn keeps deferring (toSpawnMetadata sends no model for it). A concrete
/// catalog default (Codex's) is a model like any other, never prepended.
///
/// [cachedModes] is the agent's ACP session modes (`{agentId: [{id,label}]}`,
/// only for agents whose source reported them); [agentLabels] the daemon's
/// `agent_labels` map. Cached ids the static catalog cannot describe (a
/// catalog-added agent such as Qwen Code, or a provider hand-written into
/// the machine's config) get a synthesized entry appended: the `default`
/// sentinel while the agent names no default, then its models, and the cached
/// modes as `permissionModes`, the field the generic ACP spawn path forwards
/// as the initial session mode. A static entry with no curated mode list
/// (Copilot, Kimi, Hermes) takes the cached modes too, as does one whose list
/// is only for machines that report none (Codex).
///
/// Keep in sync with `apps/web/lib/agent-catalog.ts` `catalogWithCachedModels`.
AgentCatalog catalogWithCachedModels(
  AgentCatalog base,
  Map<String, List<CachedAgentEntry>> cachedByAgent, {
  Map<String, List<Map<String, String>>> cachedModes = const {},
  Map<String, String> agentLabels = const {},
}) {
  if (cachedByAgent.isEmpty) return base;
  final known = {for (final a in base.agents) a.id};
  final synthesizedIds = cachedByAgent.keys
      .where((id) => !known.contains(id) && (cachedByAgent[id]?.isNotEmpty ?? false))
      .toList()
    ..sort();
  final synthesized = synthesizedIds.map((id) {
    final cached = [for (final e in cachedByAgent[id]!) if (e.id != 'default') e];
    final liveDefault = cached.any((e) => e.isDefault);
    final models = <CatalogModel>[
      // The agent named its own default: that one is the default, no sentinel.
      if (!liveDefault) CatalogModel(id: 'default', label: 'Default', isDefault: true),
      for (final e in cached) _liveModel(null, e, liveDefault: liveDefault),
    ];
    final label = agentLabels[id];
    return CatalogAgent(
      id: id,
      label: (label != null && label.isNotEmpty) ? label : customAgentLabel(id),
      models: models,
      thinkingEfforts: const [],
      reasoningEfforts: const [],
      permissionModes: _cachedModesAsPermissionModes(cachedModes[id]) ?? const [],
      modes: const [],
    );
  }).toList();
  final agents = base.agents.map((a) {
    final cached = cachedByAgent[a.id];
    final modesForA = a.permissionModes.isNotEmpty && !a.livePermissionModes ? null : _cachedModesAsPermissionModes(cachedModes[a.id]);
    if (cached == null || cached.isEmpty) {
      return modesForA == null ? a : a.copyWith(permissionModes: modesForA);
    }
    final liveDefault = cached.any((e) => e.isDefault);
    final catalogById = {for (final m in a.models ?? const <CatalogModel>[]) m.id: m};
    final models = [for (final e in cached) _liveModel(catalogById[e.id], e, liveDefault: liveDefault)];
    final sentinel = liveDefault ? null : a.models?.firstWhereOrNull((m) => m.isDefault && isDeferModelId(m.id));
    if (sentinel != null && !models.any((m) => m.id == sentinel.id)) {
      models.insert(0, sentinel);
    }
    return a.copyWith(models: models, permissionModes: modesForA);
  }).toList();
  return AgentCatalog(
    version: base.version,
    minCliVersion: base.minCliVersion,
    minClientVersion: base.minClientVersion,
    agents: [...agents, ...synthesized],
  );
}

/// The agent a running session's gear offers: [agentId] as [base] has it,
/// with the model list the session reported ([live], with what its agent said
/// about each model) in place of the catalog's. Only the reported ids: the
/// catalog's "let the agent pick" sentinel means nothing mid-session. The
/// catalog's own entry when nothing was reported (older daemon); null when
/// the catalog doesn't know the agent either.
///
/// When that list lacks [runningModelId] (an older daemon's can), it is added
/// from [machineModels], the machine's cached list.
CatalogAgent? sessionGearAgent(AgentCatalog base, String agentId, List<CachedAgentEntry> live, {String? runningModelId, List<CachedAgentEntry>? machineModels}) {
  final catalogAgent = base.agentById(agentId);
  final listedIds = live.isNotEmpty ? [for (final e in live) e.id] : [for (final m in catalogAgent?.models ?? const <CatalogModel>[]) m.id];
  final running = runningModelId != null && !listedIds.contains(runningModelId) ? machineModels?.where((m) => m.id == runningModelId).firstOrNull?.copyWith(isDefault: false) : null;
  if (live.isEmpty) {
    if (catalogAgent == null || running == null) return catalogAgent;
    final row = catalogWithCachedModels(base, {agentId: [running]}).agentById(agentId)?.models?.where((m) => m.id == running.id).firstOrNull;
    return row == null ? catalogAgent : catalogAgent.copyWith(models: [...?catalogAgent.models, row]);
  }
  final entries = running == null ? live : [...live, running];
  final merged = catalogWithCachedModels(base, {agentId: entries}).agentById(agentId);
  if (merged == null) return null;
  final ids = {for (final e in entries) e.id};
  return merged.copyWith(models: [for (final m in merged.models ?? const <CatalogModel>[]) if (ids.contains(m.id)) m]);
}

/// [catalog] for an automation. Nobody is there to approve, so on the default
/// mode Codex reviews its own requests (`CodexPermissions.resolve` in the
/// backend), and asking becomes a choice of its own. Unchanged for a machine
/// that lists `ask` already: its default is the user's config.toml.
///
/// The twin of `catalogForAutomations` in `apps/web/lib/agent-catalog.ts`.
AgentCatalog catalogForAutomations(AgentCatalog catalog) {
  CatalogAgent forAutomations(CatalogAgent agent) {
    if (!agent.livePermissionModes) return agent;
    CatalogEnumEntry? listed(String id) => agent.permissionModes.firstWhereOrNull((e) => e.id == id && !e.optIn);
    final asks = listed('default');
    final reviews = listed('auto');
    if (asks == null || reviews == null || listed('ask') != null) return agent;
    return agent.copyWith(permissionModes: [
      CatalogEnumEntry(id: 'default', label: reviews.label, isDefault: true),
      CatalogEnumEntry(id: 'ask', label: asks.label),
      ...agent.permissionModes.where((e) => e != asks && e != reviews),
    ]);
  }

  return AgentCatalog(
    version: catalog.version,
    minCliVersion: catalog.minCliVersion,
    minClientVersion: catalog.minClientVersion,
    agents: catalog.agents.map(forAutomations).toList(),
  );
}
