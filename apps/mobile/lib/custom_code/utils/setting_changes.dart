/// The "Opus 5.6 High → Fable 5.2 Max" lines in a chat: what the user changed
/// the session to, read from the messages that changed it. Those messages also
/// tell which agent answered which part of the chat. Twin of the web's
/// `lib/setting-changes.ts`.
library;

import 'control_messages.dart';
import 'run_with.dart';

enum _Setting { model, effort, mode }

/// With an agent in [to] it is a change of agent, and holds what each one runs
/// with. A value of [from] is missing when nobody said what it was.
class SettingChange {
  const SettingChange({required this.from, required this.to});
  final RunSettings from;
  final RunSettings to;

  @override
  bool operator ==(Object other) => other is SettingChange && other.from == from && other.to == to;

  @override
  int get hashCode => Object.hash(from, to);

  @override
  String toString() => 'SettingChange($from, $to)';
}

class SettingChanges {
  const SettingChanges({this.lines = const {}, this.hidden = const {}, this.agents = const {}});

  /// By the id of the message each is drawn before.
  final Map<String, SettingChange> lines;

  /// Messages the lines speak for.
  final Set<String> hidden;

  /// The agent each message was for or from, by message id. Empty in a chat
  /// that had one agent.
  final Map<String, String> agents;
}

const Map<String, _Setting> _settingOfControl = {
  'model': _Setting.model,
  'effort': _Setting.effort,
  'permission_mode': _Setting.mode,
  'agent_type': _Setting.mode,
};

/// How the runners confirm a change. Anything else they say about one (it
/// failed, it waits for a new session) stays in the chat.
final Map<_Setting, RegExp> _confirmations = {
  _Setting.model: RegExp(r'^Model changed to \S+$', caseSensitive: false),
  _Setting.effort: RegExp(r'^(?:Thinking )?effort changed to \S+$', caseSensitive: false),
  _Setting.mode: RegExp(r'^(?:Permission mode|Mode|Agent) changed to [^\n—]{1,80}$', caseSensitive: false),
};

({_Setting setting, String? from, String to})? _settingControl(Map message) {
  final tokens = controlTokensOf(messageTextOf(message));
  if (tokens.length != 1) return null;
  final token = tokens.single;
  final setting = _settingOfControl[token['setting']];
  final value = token['value'];
  final from = token['from'];
  if (setting == null || value is! String || value.isEmpty) return null;
  return (setting: setting, from: from is String ? from : null, to: value);
}

bool isSettingControl(Map message) => _settingControl(message) != null;

String? _value(RunSettings settings, _Setting setting) => switch (setting) {
      _Setting.model => settings.model,
      _Setting.effort => settings.effort,
      _Setting.mode => settings.mode,
    };

RunSettings _withValue(RunSettings settings, _Setting setting, String? value) => RunSettings(
      agent: settings.agent,
      model: setting == _Setting.model ? value : settings.model,
      effort: setting == _Setting.effort ? value : settings.effort,
      mode: setting == _Setting.mode ? value : settings.mode,
    );

SettingChange _add(SettingChange change, _Setting setting, String? from, String to) {
  final first = _value(change.to, setting) != null ? _value(change.from, setting) : from;
  final takenBack = first == to;
  return SettingChange(from: _withValue(change.from, setting, takenBack ? null : first), to: _withValue(change.to, setting, takenBack ? null : to));
}

SettingChange _addRun(SettingChange change, RunSettings from, RunSettings to) {
  var next = change;
  if (to.model case final model?) next = _add(next, _Setting.model, from.model, model);
  if (to.effort case final effort?) next = _add(next, _Setting.effort, from.effort, effort);
  return next;
}

const _nothing = SettingChange(from: RunSettings(), to: RunSettings());

RunSettings _agentRun(RunSettings settings) => RunSettings(agent: settings.agent, model: settings.model, effort: settings.effort);

/// [messages] in the order the chat shows them.
SettingChanges readSettingChanges(Iterable<dynamic> messages) {
  final lines = <String, SettingChange>{};
  final hidden = <String>{};
  final unconfirmed = <_Setting>{};
  // Changes with nothing said between them share one line, drawn at the first.
  String? lineAt;
  var steeredIn = _nothing;
  final agents = <String, String>{};
  // What the messages so far say runs. Until one names the agent, it is unknown
  // whose they are.
  var runs = const RunSettings();
  final unnamed = <String>[];

  void draw(String messageId, SettingChange Function(SettingChange line) change) {
    final at = lineAt ??= messageId;
    lines[at] = change(lines[at] ?? _nothing);
  }

  void switchAgent(String messageId, RunWith asked) {
    final before = runs.agent != null && asked.replaces.agent != runs.agent ? runs : asked.replaces;
    lines[messageId] = SettingChange(from: _agentRun(before), to: _agentRun(asked.asks));
    if (before.agent case final agent?) {
      for (final id in unnamed) {
        agents[id] = agent;
      }
      unnamed.clear();
    }
    runs = _agentRun(asked.asks);
  }

  void changeRun(String messageId, RunWith? asked, SettingChange waited) {
    draw(messageId, (line) {
      final next = _addRun(line, waited.from, waited.to);
      if (asked == null) return next;
      return _addRun(next, asked.replaces.agent == asked.asks.agent ? asked.replaces : runs, asked.asks);
    });
    runs = runs.withChanges(_agentRun(waited.to));
    if (asked != null) runs = runs.withChanges(_agentRun(asked.asks));
  }

  for (final message in messages.whereType<Map>()) {
    final id = messageIdOf(message);
    if (runs.agent case final agent?) {
      agents[id] = agent;
    } else {
      unnamed.add(id);
    }
    final content = messageTextOf(message);
    if (!isFromUser(message)) {
      final confirmed = unconfirmed.where((setting) => _confirmations[setting]!.hasMatch(content.trim())).firstOrNull;
      if (confirmed != null) {
        unconfirmed.remove(confirmed);
        hidden.add(id);
      } else {
        lineAt = null;
      }
      continue;
    }
    final control = _settingControl(message);
    if (control != null) {
      hidden.add(id);
      unconfirmed.add(control.setting);
      draw(id, (line) => _add(line, control.setting, control.from, control.to));
      continue;
    }
    final asked = runWithOf(message);
    final staysWith = asked?.asks.agent == null || asked!.asks.agent == (runs.agent ?? asked.replaces.agent);
    if (wasSteered(message)) {
      if (asked != null && staysWith) steeredIn = _addRun(steeredIn, asked.replaces, asked.asks);
    } else if (!isControlEnvelope(content)) {
      final waited = steeredIn;
      steeredIn = _nothing;
      if (asked != null && !staysWith) {
        switchAgent(id, asked);
        if (runs.agent case final agent?) agents[id] = agent;
      } else if (asked != null || !identical(waited, _nothing)) {
        changeRun(id, asked, waited);
      }
    }
    lineAt = null;
  }
  lines.removeWhere((_, line) => line.to.isEmpty);
  return SettingChanges(lines: lines, hidden: hidden, agents: agents);
}
