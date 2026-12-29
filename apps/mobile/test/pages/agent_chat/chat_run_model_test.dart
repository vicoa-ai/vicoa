// What is picked in a chat, through the real send path: what reaches the
// server, what the picker shows meanwhile, and what happens when it fails.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scrollable_positioned_list/scrollable_positioned_list.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/custom_code/widgets/reference_chip_controller.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';

import '../../support/fake_vicoa_api.dart';

const _session = '/api/v1/agent-instances/session-1';
const _post = 'POST $_session/messages';

String _ago(Duration ago) => DateTime.now().toUtc().subtract(ago).toIso8601String();

const _claude = <String, dynamic>{'agent': 'claude', 'model': 'claude-opus-5-6', 'thinking_effort': 'high', 'permission_mode': 'auto', 'takes_run_with': true};

Map<String, dynamic> _instance({Map<String, dynamic> config = _claude, String name = 'Claude Code', String typeId = 'type-claude', Map<String, dynamic> extra = const {}}) => {
      'id': 'session-1',
      'status': 'ACTIVE',
      'agent_type_id': typeId,
      'agent_type_name': name,
      'machine_id': 'm1',
      'project': '~/app',
      'started_at': _ago(const Duration(hours: 1)),
      'last_heartbeat_at': _ago(const Duration(seconds: 5)),
      'session_config': config,
      ...extra,
    };

final _models = <AgentChatModel>[];

AgentChatModel _chat({Map<String, dynamic> config = _claude, String name = 'Claude Code', Map<String, dynamic> extra = const {}}) {
  final model = AgentChatModel()
    ..messageController = ReferenceChipController()
    ..itemScrollController = ItemScrollController()
    ..slashCommandRpc = ((machineId, method, params) async => {'commands': <Object?>[]})
    ..instanceId = 'session-1'
    ..instanceData = _instance(config: config, name: name, extra: extra);
  _models.add(model);
  return model;
}

Map<String, dynamic> _said(String id, String content, {Duration ago = const Duration(minutes: 1), Map<String, dynamic>? metadata, bool byUser = false}) => {
      'id': id,
      'sender_type': byUser ? 'USER' : 'AGENT',
      'content': content,
      'created_at': _ago(ago),
      if (metadata != null) 'message_metadata': metadata,
    };

void main() {
  late FakeVicoaApi api;

  setUpAll(() async {
    await signInForTests();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('posthog_flutter'), (_) async => null);
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState.reset();
    await FFAppState().initializePersistedState();
    SessionLiveness.instance
      ..reset()
      ..socketUp()
      ..listSynced()
      ..rememberMachines([
        {
          'machine_id': 'm1',
          'last_heartbeat_at': _ago(const Duration(seconds: 5)),
          'metadata': {
            'available_agents': {'claude': true, 'codex': true, 'cursor': false},
          },
        },
      ]);
    var sent = 0;
    api = FakeVicoaApi()
      ..responses['/api/v1/machines/m1/agent-models'] = {'agent_models': {}, 'agent_modes': {}}
      ..responses[_post] = (Object? body) => {'id': 'server-${++sent}'};
  });

  tearDown(() {
    for (final model in _models) {
      model.disposeChatRun();
    }
    _models.clear();
    SessionLiveness.instance.reset();
  });

  /// Build the chat inside: its sends queue up behind a future of the zone it
  /// was made in, which stands still while [WidgetTester.runAsync] runs.
  Future<void> run(WidgetTester tester, Future<void> Function(BuildContext context) body) async {
    late BuildContext context;
    await tester.pumpWidget(Builder(builder: (c) {
      context = c;
      return const SizedBox();
    }));
    await tester.pumpWidget(const SizedBox());
    await tester.runAsync(() => api.run(() => body(context)));
  }

  Map<Object?, Object?> body([int index = 0]) => api.bodies[_post]![index]! as Map<Object?, Object?>;

  testWidgets('a model picked goes with the next message and is not asked for again', (tester) async {
    await run(tester, (context) async {
      final chat = _chat()..messages = [_said('a1', 'hello')];
      chat.pickRun((agentId: 'claude', model: 'claude-sonnet-5-6', effort: null));
      expect(api.bodies[_post], isNull);
      expect(chat.chatRun().current!.model, 'claude-sonnet-5-6');

      await chat.sendMessage(context, 'go');
      expect(body()['content'], 'go');
      expect(body()['run_with'], {
        'model': 'claude-sonnet-5-6',
        'replaces': {'model': 'claude-opus-5-6'},
      });
      expect(chat.chatRun().current!.model, 'claude-sonnet-5-6');

      await chat.sendMessage(context, 'and again');
      expect(body(1), isNot(contains('run_with')));
      expect(FFAppState().getChatPickedSettings('session-1'), isNull);
    });
  });

  testWidgets('a message that failed keeps its pick, and takes it along when sent again', (tester) async {
    await run(tester, (context) async {
      final chat = _chat()..messages = [_said('a1', 'hello')];
      chat.pickRun((agentId: 'claude', model: null, effort: 'low'));
      api.failures[_post] = 500;
      await chat.sendMessage(context, 'go');
      expect(chat.chatRun().runWith?.asks.effort, 'low');

      api.failures.clear();
      await chat.resendMessage(context, '${chat.messages.last['id']}');
      expect(body(1)['run_with'], {
        'effort': 'low',
        'replaces': {'effort': 'high'},
      });
      expect(chat.chatRun().runWith, isNull);
      expect(FFAppState().getChatPickedSettings('session-1'), isNull);
    });
  });

  testWidgets('a tapped option leaves the pick for the message that starts a turn', (tester) async {
    await run(tester, (context) async {
      final chat = _chat()..messages = [_said('a1', 'hello')];
      chat.pickRun((agentId: 'claude', model: 'claude-sonnet-5-6', effort: null));
      await chat.sendMessage(context, 'Yes', isOptionClick: true);
      expect(body(), isNot(contains('run_with')));
      expect(chat.chatRun().runWith?.asks.model, 'claude-sonnet-5-6');
    });
  });

  test('a Claude session in a terminal offers to skip permissions only if it started that way', () {
    bool offers(AgentChatModel chat) => chat.chatRun().modes.any((mode) => mode.id == 'bypassPermissions');
    const inTerminal = {'instance_metadata': {'source': 'terminal'}};
    expect(offers(_chat(extra: const {'instance_metadata': {'source': 'app'}})), isTrue);
    expect(offers(_chat(extra: inTerminal)), isFalse);
    expect(offers(_chat(config: {..._claude, 'permission_mode': 'bypassPermissions'}, extra: inTerminal)), isTrue);
    expect(offers(_chat(extra: inTerminal)..messages = [_said('m', '{"type":"control","setting":"permission_mode","value":"bypassPermissions"}', byUser: true)]), isTrue);
    expect(offers(_chat(config: const {'agent': 'codex', 'model': 'gpt-5.2'}, name: 'Codex', extra: inTerminal)), isTrue);
  });

  group('another agent', () {
    testWidgets('is offered when the machine has it, and brought in by the next message', (tester) async {
      await run(tester, (context) async {
        final chat = _chat()..messages = [_said('a1', 'hello')];
        expect([for (final agent in chat.chatRun().agents) agent.id], ['claude']);
        await chat.loadRunChoices();
        expect([for (final agent in chat.chatRun().agents) agent.id], ['claude', 'codex']);

        chat.pickRun((agentId: 'codex', model: null, effort: null));
        expect(chat.resolveSlashCommandAgentId(), 'codex');
        await chat.sendMessage(context, 'go');
        final runWith = body()['run_with']! as Map;
        expect(runWith['agent'], 'codex');
        expect(runWith['mode'], isNotNull);
        expect(runWith['replaces'], {'agent': 'claude', 'model': 'claude-opus-5-6', 'effort': 'high', 'mode': 'auto'});
        expect(chat.chatRun().arrivingAgent, 'codex');
      });
    });

    testWidgets("waits while the running one's question is open", (tester) async {
      await run(tester, (context) async {
        final chat = _chat()..messages = [_said('q', 'Which?\n[OPTIONS]\n1. This\n2. That\n[/OPTIONS]')];
        await chat.loadRunChoices();
        chat.pickRun((agentId: 'codex', model: null, effort: null));
        await chat.sendMessage(context, 'neither');
        expect(body(), isNot(contains('run_with')));
        expect(chat.chatRun().current!.id, 'codex');
      });
    });

    testWidgets("is not offered in someone else's session", (tester) async {
      await run(tester, (context) async {
        final chat = _chat(extra: {'is_owner': false, 'access_level': 'WRITE'});
        await chat.loadRunChoices();
        expect([for (final agent in chat.chatRun().agents) agent.id], ['claude']);
        expect(chat.canPickRun, isFalse);
      });
    });

    testWidgets('shows under its own name once it took over', (tester) async {
      final codex = {'agent': 'codex', 'model': 'gpt-5.2', 'permission_mode': 'default', 'takes_run_with': true};
      api.responses[_session] = _instance(config: codex, name: 'Codex', typeId: 'type-codex');
      await run(tester, (context) async {
        final chat = _chat()..messages = [_said('a1', 'hello')];
        chat.handleInstanceFrame({'id': 'session-1', 'user_agent_id': 'type-codex', 'session_config': codex});
        expect(chat.instanceData['agent_type_name'], 'Codex');
        expect(chat.chatRun().running.agent, 'codex');
        await Future<void>.delayed(const Duration(milliseconds: 50));
        expect(api.getsOf(_session), 1);
      });
    });
  });

  group('a session whose runner takes one change at a time', () {
    final older = {..._claude}..remove('takes_run_with');

    testWidgets('is asked at once, and shows it before it answers', (tester) async {
      await run(tester, (context) async {
        final chat = _chat(config: older);
        chat.pickRun((agentId: 'claude', model: 'claude-sonnet-5-6', effort: null));
        expect(chat.chatRun().current!.model, 'claude-sonnet-5-6');
        await Future<void>.delayed(const Duration(milliseconds: 20));
        expect(body(), {'content': 'Change model to claude-sonnet-5-6. {"type":"control","setting":"model","value":"claude-sonnet-5-6","from":"claude-opus-5-6"}'});

        chat.handleInstanceFrame({
          'id': 'session-1',
          'session_config': {...older, 'model': 'claude-haiku-5-5'},
        });
        expect(chat.chatRun().current!.model, 'claude-haiku-5-5');
      });
    });

    testWidgets('goes back to what runs when it could not be asked', (tester) async {
      var failures = 0;
      api.failures[_post] = 500;
      await run(tester, (context) async {
        final chat = _chat(config: older)..onRunChangeFailed = () => failures++;
        chat.pickRun((agentId: 'claude', model: 'claude-sonnet-5-6', effort: null));
        await Future<void>.delayed(const Duration(milliseconds: 20));
        expect(chat.chatRun().current!.model, 'claude-opus-5-6');
        expect(failures, 1);
      });
    });
  });

  testWidgets('a mode is asked for at once, going by what the session reports', (tester) async {
    // The chat's last word on it is older than the session's.
    await run(tester, (context) async {
      final chat = _chat()..messages = [_said('m', 'Change the permission mode to Plan. {"type":"control","setting":"permission_mode","value":"plan"}', byUser: true)];
      expect(chat.chatRun().next.mode, 'auto');
      chat.pickPlanMode();
      expect(chat.chatRun().next.mode, 'plan');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(body()['content'], endsWith('{"type":"control","setting":"permission_mode","value":"plan","from":"auto"}'));
    });
  });

  test('a pick waits for a return visit, unless its agent is gone by then', () {
    _chat().pickRun((agentId: 'claude', model: 'claude-sonnet-5-6', effort: null));

    final back = _chat()..restorePickedSettings();
    expect(back.chatRun().current!.model, 'claude-sonnet-5-6');

    final switched = _chat(config: {'agent': 'codex', 'model': 'gpt-5.2', 'takes_run_with': true}, name: 'Codex')..restorePickedSettings();
    expect(switched.chatRun().current!.model, 'gpt-5.2');
  });

  test('sign-out clears the picks', () {
    _chat().pickRun((agentId: 'claude', model: 'claude-sonnet-5-6', effort: null));
    FFAppState().clearAllUserData();
    final back = _chat()..restorePickedSettings();
    expect(back.chatRun().runWith, isNull);
  });

  test('a queued message taken back brings what it asked for', () {
    final chat = _chat()
      ..messages = [
        _said('q1', 'later', byUser: true, metadata: {
          'queue': {'status': 'queued'},
          'run_with': {
            'effort': 'low',
            'replaces': {'effort': 'high'},
          },
        }),
      ];
    chat.takeBackSettings('q1');
    chat.messages = [];
    expect(chat.chatRun().runWith?.asks.effort, 'low');
  });

  test('a stopped session can still be given a model, not a mode', () {
    final chat = _chat(extra: {'last_heartbeat_at': _ago(const Duration(minutes: 10))});
    expect(chat.resumesOnSend, isTrue);
    expect(chat.canPickRun, isTrue);
    expect(chat.canPickMode(chat.chatRun()), isFalse);

    final older = _chat(config: {..._claude, 'takes_run_with': false}, extra: {'last_heartbeat_at': _ago(const Duration(minutes: 10))});
    expect(older.canPickRun, isFalse);
  });
}
