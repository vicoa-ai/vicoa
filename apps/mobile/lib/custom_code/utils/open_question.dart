import '/pages/agent_chat/components/ask_user_question_panel.dart' show parseAskUserQuestionPayload;
import '/pages/agent_chat/components/message_queue_status.dart' show isHiddenByQueueStatus;
import 'run_with.dart' show messageTextOf;
import 'session_messages.dart' show newestBesidesSessionMessages;
import 'setting_changes.dart' show isSettingControl;

const String _open = '[OPTIONS]';
const String _close = '[/OPTIONS]';
final RegExp _option = RegExp(r'^\d+\.\s+.+');

/// Whether [content] ends in a block of options to tap.
bool hasOptionsBlock(String content) {
  final start = content.lastIndexOf(_open);
  final end = content.lastIndexOf(_close);
  if (start < 0 || end <= start || content.substring(end + _close.length).trim().isNotEmpty) return false;
  return content.substring(start + _open.length, end).split('\n').any((line) => _option.hasMatch(line.trim()));
}

/// Whether the agent is waiting for an answer to a question in [messages].
bool hasOpenQuestion(List<dynamic> messages) {
  final newest = newestBesidesSessionMessages([
    for (final message in messages)
      if (message is Map && !isSettingControl(message) && !isHiddenByQueueStatus(message)) message,
  ]);
  return newest is Map && (parseAskUserQuestionPayload(newest) != null || hasOptionsBlock(messageTextOf(newest)));
}
