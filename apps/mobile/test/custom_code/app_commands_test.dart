import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/backend/agent_catalog.dart';
import 'package:vicoa/constants/slash_commands.dart';
import 'package:vicoa/custom_code/utils/chat_annotations.dart';
import 'package:vicoa/custom_code/utils/fork_transcript.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/custom_code/utils/slash_command_utils.dart';
import 'package:vicoa/custom_code/widgets/reference_chip_controller.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';
import 'package:vicoa/pages/agent_chat/components/chat_agent_picker.dart';
import 'package:vicoa/pages/agent_chat/components/chat_input_area.dart';
import 'package:vicoa/pages/agent_chat/components/chat_usage_indicator.dart';
import 'package:vicoa/pages/agent_chat/components/slash_commands.dart';
import 'package:vicoa/pages/new_session/new_session_model.dart';

String _ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();

AgentChatModel _chat(String agentName, Map<String, dynamic> config, {bool agentGone = false, Map<String, dynamic> extra = const {}}) => AgentChatModel()
  ..instanceId = 's-$agentName-$agentGone'
  ..instanceData = <String, dynamic>{
    'id': 's-$agentName-$agentGone',
    'status': 'ACTIVE',
    'agent_type_name': agentName,
    'session_config': config,
    'machine_id': 'm1',
    'project': '~/app',
    'started_at': _ago(const Duration(hours: 1)),
    'last_heartbeat_at': _ago(agentGone ? const Duration(minutes: 10) : const Duration(seconds: 5)),
    ...extra,
  }
  ..messages = [
    {'id': 'u', 'sender_type': 'USER', 'content': 'hi'},
    {'id': 'a', 'sender_type': 'AGENT', 'content': 'hello'},
  ];

class _Composer with SlashCommandMixin {
  _Composer(this.agentId, this.offered);
  final String agentId;
  final Set<AppCommand> offered;
  final controller = TextEditingController();

  @override
  TextEditingController get slashCommandTextController => controller;
  @override
  VoidCallback? get slashCommandOnStateChanged => null;
  @override
  String? resolveSlashCommandAgentId() => agentId;
  @override
  String? resolveSlashCommandMachineId() => null;
  @override
  String? resolveSlashCommandProjectPath() => null;
  @override
  Set<AppCommand> resolveAppCommands() => offered;
}

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
    SessionLiveness.instance
      ..reset()
      ..socketUp()
      ..listSynced()
      ..rememberMachines([
        {'machine_id': 'm1', 'last_heartbeat_at': _ago(const Duration(seconds: 5))},
      ]);
  });
  tearDown(SessionLiveness.instance.reset);

  const session = {AppCommand.newSession, AppCommand.fork, AppCommand.rename};
  const config = {AppCommand.model, AppCommand.effort, AppCommand.permissions};

  group('in a chat', () {
    test('Claude has them all, usage once some was reported', () {
      expect(_chat('Claude Code', {'agent': 'claude'}).resolveAppCommands(), {...config, AppCommand.plan, ...session});
      final reported = _chat('Claude Code', {'agent': 'claude'}, extra: {
        'instance_metadata': {
          'usage': {
            'context': {'used_tokens': 1000, 'max_tokens': 200000},
          },
        },
      });
      expect(reported.resolveAppCommands(), contains(AppCommand.usage));
    });

    test('Codex has no plan mode', () {
      expect(_chat('Codex', {'agent': 'codex'}).resolveAppCommands(), {...config, ...session});
    });

    test('an ACP agent has what it reported, and the models the catalog lists until it reports its own', () {
      final modes = [
        {'id': 'https://example.com/session-modes#agent', 'label': 'Agent'},
        {'id': 'https://example.com/session-modes#plan', 'label': 'Plan'},
      ];
      expect(
        _chat('Copilot CLI', {'agent': 'copilot', 'available_modes': modes}).resolveAppCommands(),
        {AppCommand.model, AppCommand.permissions, AppCommand.plan, ...session},
      );
      expect(_chat('My Agent', {'agent': 'my-agent'}).resolveAppCommands(), session);
    });

    test('a stopped agent has nothing to configure', () {
      expect(_chat('Claude Code', {'agent': 'claude'}, agentGone: true).resolveAppCommands(), session);
    });

    test("someone else's session can't be renamed or forked", () {
      expect(_chat('Claude Code', {'agent': 'claude'}, extra: {'is_owner': false}).resolveAppCommands().intersection(session), isEmpty);
    });

    test('nothing to fork before the agent has said anything', () {
      final chat = _chat('Claude Code', {'agent': 'claude'})..messages = [];
      expect(chat.resolveAppCommands(), isNot(contains(AppCommand.fork)));
    });
  });

  group('on the new-session screen', () {
    NewSessionModel sheet(String agent) => NewSessionModel()
      ..agentCatalog = agentCatalogFallback()
      ..selectedAgentType = agent;

    test('the config ones the picked agent has', () {
      expect(sheet('claude').resolveAppCommands(), {...config, AppCommand.plan});
      expect(sheet('codex').resolveAppCommands(), config);
      expect(sheet('opencode').resolveAppCommands(), contains(AppCommand.plan));
    });

    test('/plan picks Plan and keeps the rest', () {
      final claude = sheet('claude')..setSessionConfig(SessionConfig(agent: 'claude', model: 'opus', thinkingEffort: 'high'));
      claude.switchToPlanMode();
      expect(claude.storedConfigFor('claude').toJson(), {'agent': 'claude', 'model': 'opus', 'thinking_effort': 'high', 'permission_mode': 'plan'});

      final opencode = sheet('opencode')..switchToPlanMode();
      expect(opencode.storedConfigFor('opencode').opencodeMode, 'plan');
    });
  });

  group('next to the agent\'s own', () {
    List<String> names(List<SlashCommand> commands) => [for (final c in commands) '${c.command}${c.appCommand == null ? '' : '*'}'];
    const reported = [
      SlashCommand(command: '/ship', description: '', source: 'custom'),
      SlashCommand(command: '/model', description: '', source: 'custom'),
    ];

    test("ours come first, and a user's file of the same name wins on Claude and Codex", () {
      expect(names(withAppCommands(reported, 'claude', const {AppCommand.model, AppCommand.plan})), ['/plan*', '/ship', '/model']);
    });

    test("ours replace another agent's built-in of the same name", () {
      expect(names(withAppCommands(reported, 'copilot', const {AppCommand.model, AppCommand.newSession})), ['/model*', '/new*', '/ship']);
    });

    test('Codex has no commands of its own until its machine lists them', () {
      expect(getDefaultCommands('codex'), isEmpty);
    });
  });

  group('in the draft', () {
    test('typing finds one, and carrying it out leaves the rest of the draft', () {
      final composer = _Composer('codex', const {AppCommand.model});
      composer.controller.value = const TextEditingValue(text: '/mod fix the bug', selection: TextSelection.collapsed(offset: 4));
      composer.filterSlashCommands(composer.controller.text);
      expect(composer.filteredSlashCommands.single.appCommand, AppCommand.model);

      composer.removeSlashCommand();
      expect(composer.controller.text, 'fix the bug');
      expect(composer.showSlashCommandSuggestions, isFalse);
    });

    test('sent whole it is the command, with anything else it is a message', () {
      final composer = _Composer('codex', const {AppCommand.model});
      expect(composer.typedAppCommand(' /model\n'), AppCommand.model);
      expect(composer.typedAppCommand('/model opus'), isNull);
      expect(composer.typedAppCommand('/plan'), isNull);
      expect(composer.typedAppCommand(''), isNull);
    });
  });

  test('/new hands over the place to start in, with no text', () {
    const place = ChatAnnotationHandoff(annotations: [], machineId: 'm1', directory: '/code/app', agentType: 'claude');
    final read = ChatAnnotationHandoff.fromJson(place.toJson());
    expect((read?.machineId, read?.directory, read?.agentType), ('m1', '/code/app', 'claude'));
    expect(NewSessionModel(annotationHandoff: read).composeFirstMessage(), '');
    expect(ChatAnnotationHandoff.fromJson(const ChatAnnotationHandoff(annotations: []).toJson()), isNull);
  });

  test('a fork of the whole conversation ends at the latest agent message', () {
    expect(
      lastAgentMessage([
        {'id': '1', 'sender_type': 'AGENT'},
        {'id': '2', 'sender_type': 'AGENT'},
        {'id': '3', 'sender_type': 'USER'},
      ])?['id'],
      '2',
    );
    expect(lastAgentMessage([{'id': '3', 'sender_type': 'USER'}]), isNull);
  });

  testWidgets('the composer opens its sheets', (tester) async {
    final usage = GlobalKey<ChatUsageIndicatorState>();
    final chat = _chat('Claude Code', {'agent': 'claude'}, extra: {
      'machine_id': null,
      'instance_metadata': {
        'usage': {
          'context': {'used_tokens': 1000, 'max_tokens': 200000},
        },
      },
    })
      ..messageController = ReferenceChipController()
      ..messageFocusNode = FocusNode();
    await tester.pumpWidget(MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Scaffold(
        body: Align(
          alignment: Alignment.bottomCenter,
          child: ChatInputArea(
            model: chat,
            onPickAgent: () => showChatAgentPicker(tester.element(find.byType(ChatInputArea)), chat, ValueNotifier(0)),
            onSendMessage: (_) async {},
            onRequestAutoScroll: () {},
            onOpenWebPreview: () {},
            usageKey: usage,
          ),
        ),
      ),
    ));

    final l10n = AppLocalizations.of(tester.element(find.byType(ChatInputArea)));
    usage.currentState!.openSheet();
    await tester.pumpAndSettle();
    expect(find.text(l10n.sessionUsageTitle), findsOneWidget);
    Navigator.of(tester.element(find.text(l10n.sessionUsageTitle))).pop();
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.settings_outlined));
    await tester.pumpAndSettle();
    expect(find.text(l10n.agentConfigEffort), findsOneWidget);
    Navigator.of(tester.element(find.text(l10n.agentConfigEffort))).pop();
    await tester.pumpAndSettle();
  });

  testWidgets('each is described in the app\'s language', (tester) async {
    Future<void> pump(Locale locale) => tester.pumpWidget(MaterialApp(
          locale: locale,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: SlashCommandSuggestions(visible: true, commands: [SlashCommand.app(AppCommand.plan)], onCommandSelected: (_) async {}),
          ),
        ));
    await pump(const Locale('en'));
    expect(find.text('Switch to Plan mode'), findsOneWidget);
    await pump(const Locale('zh'));
    await tester.pumpAndSettle();
    expect(find.text('切换到计划模式'), findsOneWidget);
  });
}
