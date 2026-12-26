/// Messages one agent session sent to another, and what a session says about
/// the one that started it. A port of the web's `lib/session-messages.ts` and
/// `lib/started-sessions.ts`; the wire format is the backend's
/// `protocol/session_messages.py`.
///
/// They are stored as user messages, so everything that lists or delivers
/// messages carries them, and must not be drawn as something the user typed.
library;

import '/flutter_flow/app_locale.dart' show tr;

/// Something that happened to the sender, rather than something it wrote.
enum SessionEvent {
  turnEnded('turn_ended'),
  asks('asks'),
  interrupted('interrupted'),
  rateLimited('rate_limited'),
  limitOver('limit_over'),
  failed('failed'),
  killed('killed'),
  offline('offline'),
  agentStopped('agent_stopped'),
  recovered('recovered');

  const SessionEvent(this.wire);

  final String wire;

  static SessionEvent? named(Object? wire) {
    for (final event in values) {
      if (event.wire == wire) return event;
    }
    return null;
  }
}

class SessionMessage {
  const SessionMessage({required this.fromSessionId, required this.title, required this.event, required this.isAnswer, required this.body});

  final String fromSessionId;
  final String? title;
  final SessionEvent? event;

  final bool isAnswer;

  /// Without the header line written for the agent.
  final String body;
}

final RegExp _header = RegExp(
  r'^\[From agent session (?:"([^\n]*)" )?\([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\)\](?:\n|$)',
  caseSensitive: false,
);

bool opensWithSessionHeader(String content) => _header.hasMatch(content);

SessionMessage? sessionMessageOf(dynamic message) {
  if (message is! Map) return null;
  final sender = message['sender_type']?.toString().toLowerCase();
  if (sender != 'user' && sender != 'human') return null;
  final metadata = message['message_metadata'];
  if (metadata is! Map) return null;
  final fromSessionId = metadata['from_session_id'];
  if (fromSessionId is! String) return null;
  final content = message['content']?.toString() ?? '';
  final header = _header.firstMatch(content);
  final title = metadata['from_session_title'] ?? header?.group(1);
  return SessionMessage(
    fromSessionId: fromSessionId,
    title: title is String && title.isNotEmpty ? title : null,
    event: SessionEvent.named(metadata['session_event']),
    isAnswer: metadata['answers'] is String,
    body: header == null ? content : content.substring(header.end),
  );
}

String messagePreview(String text) {
  final header = _header.firstMatch(text);
  if (header == null) return text;
  final title = header.group(1) ?? '';
  return '↪ ${title.isEmpty ? tr().sessionMessageUnnamedSender : title}: ${text.substring(header.end)}';
}

/// What other sessions wrote can land while the agent's question is still open,
/// and doesn't answer it.
dynamic newestBesidesSessionMessages(List<dynamic> messages) {
  for (final message in messages.reversed) {
    final sent = sessionMessageOf(message);
    if (sent == null || sent.isAnswer) return message;
  }
  return null;
}

Object? _instanceMetadata(Map<dynamic, dynamic> session, String key) {
  final metadata = session['instance_metadata'];
  return metadata is Map ? metadata[key] : null;
}

String? startedBySessionId(Map<dynamic, dynamic> session) {
  final id = _instanceMetadata(session, 'started_by_session_id');
  return id is String && id.isNotEmpty ? id : null;
}

/// Whether the session's agent is waiting on the user. A turn another session
/// began, and will hear the end of, leaves the session idle without that.
bool awaitsUser(Map<dynamic, dynamic> session, String? status) =>
    status == 'AWAITING_INPUT' && _instanceMetadata(session, 'quiet_turn_end') != true;
