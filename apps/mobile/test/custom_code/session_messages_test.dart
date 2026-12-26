import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/session_messages.dart';
import 'package:vicoa/pages/agent_chat/components/message_queue_status.dart';

const _id = '7a3c0f5e-2222-4444-8888-0123456789ab';
const _header = '[From agent session "Fix login" ($_id)]\n';

Map<String, dynamic> _sent(String content, {Map<String, dynamic> metadata = const {}, String sender = 'USER'}) => {
      'sender_type': sender,
      'content': content,
      'message_metadata': {'from_session_id': _id, ...metadata},
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('sessionMessageOf', () {
    test('takes the header off the body', () {
      final sent = sessionMessageOf(_sent('${_header}Tests pass.\n\nMerged.'))!;
      expect(sent.fromSessionId, _id);
      expect(sent.title, 'Fix login');
      expect(sent.body, 'Tests pass.\n\nMerged.');
      expect(sent.event, isNull);
      expect(sent.isAnswer, isFalse);
    });

    test('an answer has no header; the title comes from the metadata', () {
      final sent = sessionMessageOf(_sent('Yes', metadata: {'from_session_title': 'Release', 'answers': 'm9'}))!;
      expect(sent.title, 'Release');
      expect(sent.isAnswer, isTrue);
      expect(sent.body, 'Yes');
    });

    test('reads the event, and ignores one it does not know', () {
      expect(sessionMessageOf(_sent(_header, metadata: {'session_event': 'rate_limited'}))!.event, SessionEvent.rateLimited);
      expect(sessionMessageOf(_sent(_header, metadata: {'session_event': 'later'}))!.event, isNull);
    });

    test('is null for what a person typed, header or not, and for agent text', () {
      expect(sessionMessageOf({'sender_type': 'USER', 'content': '${_header}hi'}), isNull);
      expect(sessionMessageOf(_sent('${_header}hi', sender: 'AGENT')), isNull);
      expect(sessionMessageOf('text'), isNull);
    });
  });

  test('messagePreview names the sender', () {
    expect(messagePreview('${_header}Tests pass.'), '↪ Fix login: Tests pass.');
    expect(messagePreview('[From agent session ($_id)]\nhi'), '↪ another session: hi');
    expect(messagePreview('plain'), 'plain');
  });

  test('newestBesidesSessionMessages passes over what lands while a prompt is open', () {
    final prompt = {'sender_type': 'AGENT', 'content': 'Which one?'};
    final answer = _sent('The first', metadata: {'answers': 'm1'});
    expect(newestBesidesSessionMessages([prompt, _sent('${_header}done')]), prompt);
    expect(newestBesidesSessionMessages([prompt, answer, _sent('${_header}done')]), answer);
    expect(newestBesidesSessionMessages([]), isNull);
  });

  test('control text a session quotes is text', () {
    const control = '{"type":"control","action":"persist_only"}';
    expect(isControlOrArtifactMessage({'content': control}), isTrue);
    expect(isControlOrArtifactMessage({'content': '$_header$control'}), isFalse);
    expect(isPersistOnlyArtifact({'content': 'Q: a\n$control'}), isTrue);
    expect(isPersistOnlyArtifact({'content': '${_header}Q: a\n$control'}), isFalse);
  });

  test('awaitsUser leaves out a turn that ended quietly', () {
    expect(awaitsUser({}, 'AWAITING_INPUT'), isTrue);
    expect(awaitsUser({'instance_metadata': {'quiet_turn_end': true}}, 'AWAITING_INPUT'), isFalse);
    expect(awaitsUser({}, 'ACTIVE'), isFalse);
  });

  test('startedBySessionId', () {
    expect(startedBySessionId({'instance_metadata': {'started_by_session_id': _id}}), _id);
    expect(startedBySessionId({'instance_metadata': {'started_by_session_id': ''}}), isNull);
    expect(startedBySessionId({'instance_metadata': null}), isNull);
  });
}
