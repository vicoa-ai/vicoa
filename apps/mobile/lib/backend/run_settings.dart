import 'package:flutter/foundation.dart';

String? _text(Object? value) => value is String && value.isNotEmpty ? value : null;

/// What an agent runs with. A null field is one nobody named.
@immutable
class RunSettings {
  const RunSettings({this.agent, this.model, this.effort, this.mode});

  factory RunSettings.fromJson(Object? raw) => raw is Map
      ? RunSettings(agent: _text(raw['agent']), model: _text(raw['model']), effort: _text(raw['effort']), mode: _text(raw['mode']))
      : const RunSettings();

  /// Catalog id.
  final String? agent;
  final String? model;

  /// Empty leaves it to the agent.
  final String? effort;

  /// The permission mode, or the agent mode of an agent that has those.
  final String? mode;

  bool get isEmpty => toJson().isEmpty;

  RunSettings withChanges(RunSettings changes) => RunSettings(
        agent: changes.agent ?? agent,
        model: changes.model ?? model,
        effort: changes.effort ?? effort,
        mode: changes.mode ?? mode,
      );

  Map<String, String> toJson() => {
        if (_text(agent) case final agent?) 'agent': agent,
        if (_text(model) case final model?) 'model': model,
        if (_text(effort) case final effort?) 'effort': effort,
        if (_text(mode) case final mode?) 'mode': mode,
      };

  @override
  bool operator ==(Object other) => other is RunSettings && other.agent == agent && other.model == model && other.effort == effort && other.mode == mode;

  @override
  int get hashCode => Object.hash(agent, model, effort, mode);

  @override
  String toString() => 'RunSettings($agent, $model, $effort, $mode)';
}
