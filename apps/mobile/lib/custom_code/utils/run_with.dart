/// The agent, model and effort a message asks to run with
/// (`message_metadata.run_with`). A pick in the composer is kept until the next
/// message takes it along, so the turn that answers the message is the first to
/// run that way. Twin of the web's `lib/run-with.ts`.
library;

import '/backend/agent_catalog.dart' show modelToAskFor;
import '/backend/run_settings.dart';
import 'control_messages.dart';
import 'message_time.dart';

export '/backend/run_settings.dart';

/// [asks] holds only what changes, and [replaces] the old values of the same
/// fields. With an agent, [asks] holds all of that agent's settings and
/// [replaces] all of the old agent's.
class RunWith {
  const RunWith({required this.asks, required this.replaces});
  final RunSettings asks;
  final RunSettings replaces;

  Map<String, dynamic> toJson() => {...asks.toJson(), 'replaces': replaces.toJson()};

  @override
  bool operator ==(Object other) => other is RunWith && other.asks == asks && other.replaces == replaces;

  @override
  int get hashCode => Object.hash(asks, replaces);

  @override
  String toString() => 'RunWith($asks, replaces: $replaces)';
}

String messageIdOf(Map message) => message['id']?.toString() ?? '';

String messageTextOf(Map message) => message['content']?.toString() ?? '';

bool isFromUser(Map message) {
  final sender = message['sender_type']?.toString().toLowerCase();
  return sender == 'user' || sender == 'human';
}

Map _metadataOf(Map message) {
  final metadata = message['message_metadata'];
  return metadata is Map ? metadata : const {};
}

Map _queueOf(Map message) {
  final queue = _metadataOf(message)['queue'];
  return queue is Map ? queue : const {};
}

/// Null as well when the agent it asked for couldn't start: nothing changed.
RunWith? runWithOf(Map message) {
  final raw = _metadataOf(message)['run_with'];
  if (raw is! Map || raw['failed'] == true) return null;
  final asks = RunSettings.fromJson(raw);
  return asks.isEmpty ? null : RunWith(asks: asks, replaces: RunSettings.fromJson(raw['replaces']));
}

/// Whether the session's runner reads `run_with`. Older ones only know the
/// control message, which takes effect at once.
bool takesRunWith(dynamic instance) {
  final config = instance is Map ? instance['session_config'] : null;
  return config is Map && config['takes_run_with'] == true;
}

/// What runs once the messages on their way ([settingsOnTheirWay]) have been
/// taken.
RunSettings settingsAfter(RunSettings running, RunSettings sent) => sent.agent != null && sent.agent != running.agent ? sent : running.withChanges(sent);

/// What is picked once a queued message goes back into the field: what it asked
/// for, under anything picked since.
RunSettings pickedAfterRetrieve(RunWith asked, RunSettings picked) => picked.agent != null ? picked : asked.asks.withChanges(picked);

/// Null when the message would run with [next] anyway.
RunWith? runWithFor(RunSettings next, {required RunSettings running, required RunSettings sent}) {
  final before = settingsAfter(running, sent);
  if (next.agent != before.agent || sent.agent != null) {
    // The message on its way may still be cancelled, so this one asks for all
    // of it again, and says what it changes if it turns out to be the first.
    return RunWith(
      asks: RunSettings(agent: next.agent, model: modelToAskFor(next.agent, next.model), effort: next.effort, mode: next.mode),
      replaces: next.agent == before.agent ? running : before,
    );
  }
  bool changes(String? wanted, String? runs) => wanted != null && wanted.isNotEmpty && wanted != runs;
  final model = changes(next.model, before.model);
  final effort = changes(next.effort, before.effort);
  if (!model && !effort) return null;
  return RunWith(
    asks: RunSettings(model: model ? next.model : null, effort: effort ? next.effort : null),
    replaces: RunSettings(model: model ? before.model : null, effort: effort ? before.effort : null),
  );
}

/// A steered message leaves its change to the next turn.
bool wasSteered(Map message) => _queueOf(message)['steered'] == true;

bool _isCancelled(Map message) => _queueOf(message)['status'] == 'cancelled';

/// When the agent took the message, else when it was written.
DateTime? messageTakenAt(Map message) {
  final queue = _queueOf(message);
  final takenAt = queue['status'] == 'consumed' ? parseMessageTimestamp(queue['consumed_at']) : null;
  return takenAt ?? parseMessageTimestamp(message['created_at']);
}

bool _isWaiting(Map message) {
  final status = _queueOf(message)['status'];
  return status == 'queued' || status == 'steer' || message['_optimistic'] == true;
}

/// What the messages on their way to the agent ask for: the ones still waiting,
/// and the last one it took until it answers. By then the session reports what
/// it runs with, or that it couldn't change.
RunSettings settingsOnTheirWay(Iterable<dynamic> messages) {
  final all = messages.whereType<Map>().toList();
  final asks = all.where((message) => isFromUser(message) && !isControlEnvelope(messageTextOf(message))).toList();
  if (!asks.any((message) => runWithOf(message) != null)) return const RunSettings();
  var answeredAt = DateTime.utc(0);
  for (final message in all) {
    if (isFromUser(message)) continue;
    final at = parseMessageTimestamp(message['created_at']);
    if (at != null && at.isAfter(answeredAt)) answeredAt = at;
  }
  var settledAt = DateTime.utc(0);
  for (final message in asks) {
    if (_isWaiting(message) || wasSteered(message) || _isCancelled(message)) continue;
    final takenAt = messageTakenAt(message);
    if (takenAt != null && takenAt.isBefore(answeredAt) && takenAt.isAfter(settledAt)) settledAt = takenAt;
  }
  var settings = const RunSettings();
  for (final message in asks) {
    if (_isCancelled(message)) continue;
    final takenAt = messageTakenAt(message);
    if (!_isWaiting(message) && (takenAt == null || !takenAt.isAfter(settledAt))) continue;
    final asked = runWithOf(message)?.asks;
    if (asked == null) continue;
    settings = asked.agent != null ? asked : settings.withChanges(asked);
  }
  return settings;
}

RunWith? _switchIn(Map message) {
  if (!isFromUser(message) || _isCancelled(message)) return null;
  final asked = runWithOf(message);
  return asked?.asks.agent != null && asked!.asks.agent != asked.replaces.agent ? asked : null;
}

/// The part of a chat its running agent answered: from the message that brought
/// it in.
List<dynamic> sinceAgentSwitch(List<dynamic> messages, String runningAgent) {
  final at = messages.lastIndexWhere((message) => message is Map && _switchIn(message)?.asks.agent == runningAgent);
  return at < 0 ? messages : messages.sublist(at);
}

class LeftAgent {
  const LeftAgent({required this.settings, this.modeAfter});
  final RunSettings settings;

  /// The mode the next agent got in place of its own.
  final String? modeAfter;
}

/// The agents that ran here before, by id.
Map<String, LeftAgent> agentsBefore(Iterable<dynamic> messages) {
  final left = <String, LeftAgent>{};
  for (final message in messages.whereType<Map>()) {
    final asked = _switchIn(message);
    final agent = asked?.replaces.agent;
    if (asked == null || agent == null) continue;
    left[agent] = LeftAgent(settings: asked.replaces, modeAfter: asked.asks.mode);
  }
  return left;
}

/// [messages] with each one that had to wait where the agent took it, not where
/// it was written, so the chat reads as question and answer.
List<dynamic> inOrderTaken(List<dynamic> messages) {
  bool waited(dynamic message) => message is Map && parseMessageTimestamp(_queueOf(message)['consumed_at']) != null;
  if (!messages.any(waited)) return messages;
  final ordered = <({dynamic message, DateTime? at})>[];
  final late = <({dynamic message, DateTime at})>[];
  for (final message in messages) {
    final at = message is Map && message['_optimistic'] != true ? messageTakenAt(message) : null;
    if (at != null && waited(message)) {
      late.add((message: message, at: at));
    } else {
      ordered.add((message: message, at: at));
    }
  }
  for (final entry in late) {
    final before = ordered.lastIndexWhere((other) => other.at != null && !other.at!.isAfter(entry.at));
    ordered.insert(before + 1, entry);
  }
  return [for (final entry in ordered) entry.message];
}
