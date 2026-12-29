import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/chat_run.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';
import 'package:vicoa/pages/agent_chat/components/chat_agent_picker.dart';

AgentChatModel _chat(String name, Map<String, dynamic>? config) => AgentChatModel()..instanceData = {'agent_type_name': name, if (config != null) 'session_config': config};

ChatRun _run(String name, Map<String, dynamic>? config) => _chat(name, config).chatRun();

const _modes = [
  {'id': 'agent', 'label': 'Agent'},
  {'id': 'plan', 'label': 'Plan'},
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('an agent that reports its models and modes is shown with those', () {
    final run = _run('Cursor', {
      'available_modes': _modes,
      'current_mode': 'plan',
      'available_models': [
        {'id': 'auto', 'label': 'Auto'},
      ],
      'current_model': 'auto',
    });
    expect([for (final mode in run.modes) mode.id], ['agent', 'plan']);
    expect(run.next.mode, 'plan');
    expect([for (final model in run.current!.models) model.id], ['auto']);
    expect(run.current!.model, 'auto');
  });

  test('what it was started with stands until it reports what it runs', () {
    final run = _run('Gemini', {'permission_mode': 'yolo', 'model': 'gemini-2.5-flash', 'available_modes': [{'id': 'yolo', 'label': 'Yolo'}]});
    expect(run.next.mode, 'yolo');
    expect(run.current!.model, 'gemini-2.5-flash');
  });

  test('one nothing is known of shows nothing to pick', () {
    expect(hasAgentToShow(_chat('My Agent', const {})), isFalse);
    expect(hasAgentToShow(_chat('Cursor', const {})), isTrue);
    expect(hasAgentToShow(AgentChatModel()), isFalse);
  });

  test('OpenCode shows its agent mode, Claude the last one the chat names', () {
    expect(_run('OpenCode', {'agent': 'opencode'}).next.mode, 'build');
    final chat = _chat('Claude Code', {'agent': 'claude'})
      ..messages = [
        {'id': '1', 'sender_type': 'USER', 'content': 'Change the permission mode to Plan. {"type":"control","setting":"permission_mode","value":"plan"}'},
      ];
    expect(chat.chatRun().next.mode, 'plan');
  });
}
