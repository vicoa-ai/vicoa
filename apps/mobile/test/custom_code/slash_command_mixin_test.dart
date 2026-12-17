import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:path_provider_platform_interface/path_provider_platform_interface.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/constants/slash_commands.dart';
import 'package:vicoa/custom_code/actions/index.dart' as actions;
import 'package:vicoa/custom_code/actions/ws_client.dart';
import 'package:vicoa/custom_code/utils/slash_command_utils.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';
import 'package:vicoa/pages/automations/session_target.dart';
import 'package:vicoa/pages/common/mention_prompt_field.dart';
import 'package:vicoa/pages/new_session/new_session_model.dart';

class _CacheDirectory extends PathProviderPlatform {
  _CacheDirectory(this.path);
  final String path;

  @override
  Future<String?> getApplicationCachePath() async => path;
}

class _Composer with SlashCommandMixin {
  _Composer(this.agentId, this.projectPath);
  String? agentId;
  String? projectPath;
  final controller = TextEditingController();

  @override
  TextEditingController get slashCommandTextController => controller;
  @override
  VoidCallback? get slashCommandOnStateChanged => null;
  @override
  String? resolveSlashCommandAgentId() => agentId;
  @override
  String? resolveSlashCommandMachineId() => 'mac';
  @override
  String? resolveSlashCommandProjectPath() => projectPath;

  void type(String text) {
    controller.text = text;
    filterSlashCommands(text);
  }

  List<String> get shown => showSlashCommandSuggestions ? [for (final c in filteredSlashCommands) c.command] : const [];
}

class _FakeDaemon {
  final Map<String, List<String>> lists = {};
  final List<Map<String, dynamic>> asked = [];
  final Map<String, Completer<void>> held = {};
  String? failure;

  Future<Map<String, dynamic>> call(String machineId, String method, Map<String, dynamic> params) async {
    asked.add({'machine': machineId, ...params});
    final key = '${params['agent_type']} ${params['cwd']}';
    await held[key]?.future;
    if (failure case final code?) throw RpcException(code);
    final names = lists[key] ?? const <String>[];
    final hash = 'hash of ${names.join(',')}';
    if (params['known_hash'] == hash) return {'unchanged': true, 'hash': hash};
    return {
      'commands': [for (final name in names) {'name': name, 'description': name, 'kind': 'command'}],
      'hash': hash,
    };
  }
}

/// Let the reads that are under way finish: they touch real files.
Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 150));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory directory;
  late _FakeDaemon daemon;

  setUp(() async {
    kEnableDebugLogging = false;
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
    directory = await Directory.systemTemp.createTemp('slash-commands');
    PathProviderPlatform.instance = _CacheDirectory(directory.path);
    await actions.SlashCommandsCache.instance.clearAll();
    actions.resetCommandIndexSupport();
    daemon = _FakeDaemon()
      ..lists['copilot /code/app'] = ['fleet', 'review-pr']
      ..lists['claude /code/app'] = ['ship'];
  });
  tearDown(() async {
    await settle();
    await directory.delete(recursive: true);
  });

  _Composer composer(String agentId) => _Composer(agentId, '/code/app')..slashCommandRpc = daemon.call;

  test('a Copilot session lists what Copilot announced and nothing of Claude', () async {
    final copilot = composer('copilot');
    await copilot.loadSlashCommands();
    copilot.type('/');
    expect(copilot.shown, ['/fleet', '/review-pr']);
    expect(daemon.asked.first, {'machine': 'mac', 'agent_type': 'copilot', 'cwd': '/code/app'});
  });

  test('a Claude session lists the built-in commands, then its own', () async {
    final claude = composer('claude');
    await claude.loadSlashCommands();
    claude.type('/');
    expect(claude.shown, [...getDefaultCommands('claude').map((c) => c.command), '/ship']);
  });

  test('an agent that announced nothing shows no list', () async {
    final cursor = composer('cursor');
    await cursor.loadSlashCommands();
    cursor.type('/foo');
    await settle();
    expect(cursor.showSlashCommandSuggestions, isFalse);
    expect(cursor.slashCommands, isEmpty);
  });

  test('commands announced while the chat is open show on the next "/"', () async {
    final copilot = composer('copilot');
    await copilot.loadSlashCommands();
    daemon.lists['copilot /code/app'] = ['fleet', 'new-one', 'review-pr'];

    copilot.type('/');
    await settle();
    expect(copilot.shown, ['/fleet', '/review-pr']);

    copilot.type('');
    copilot.type('/');
    expect(copilot.shown, ['/fleet', '/new-one', '/review-pr']);
  });

  test('a first list that arrives after "/" was typed shows without another keystroke', () async {
    final copilot = composer('copilot')..type('/');
    expect(copilot.shown, isEmpty);
    await settle();
    expect(copilot.shown, ['/fleet', '/review-pr']);
  });

  test('a late list does not bring back a popup the person closed', () async {
    daemon.held['copilot /code/app'] = Completer();
    final copilot = composer('copilot')..type('/');
    copilot.hideSlashCommandSuggestions();
    daemon.held['copilot /code/app']!.complete();
    await settle();
    expect(copilot.shown, isEmpty);
    expect(copilot.slashCommands.map((c) => c.command), ['/fleet', '/review-pr']);
  });

  test("switching agent while the first one's answer is on its way", () async {
    daemon.held['claude /code/app'] = Completer();
    final sheet = composer('claude');
    unawaited(sheet.loadSlashCommands());
    sheet.agentId = 'copilot';
    await sheet.loadSlashCommands();
    daemon.held['claude /code/app']!.complete();
    await settle();

    sheet.type('/');
    expect(sheet.shown, ['/fleet', '/review-pr']);

    sheet.type('');
    sheet.agentId = 'claude';
    sheet.type('/');
    expect(sheet.shown, contains('/ship'));
    expect(sheet.shown, isNot(contains('/fleet')));
  });

  test("switching agent with the list open takes the first agent's rows away", () async {
    final sheet = composer('claude');
    await sheet.loadSlashCommands();
    sheet.type('/');
    expect(sheet.shown, contains('/clear'));

    sheet.agentId = 'copilot';
    final read = sheet.loadSlashCommands();
    expect(sheet.shown, isEmpty);
    await read;
    expect(sheet.shown, ['/fleet', '/review-pr']);
  });

  test('each folder has its own list', () async {
    daemon.lists['copilot /code/other'] = ['deploy'];
    final sheet = composer('copilot');
    await sheet.loadSlashCommands();
    sheet.projectPath = '/code/other';
    sheet.type('/');
    expect(sheet.shown, isEmpty);
    await settle();
    expect(sheet.shown, ['/deploy']);
  });

  group('offline after one good load', () {
    test('the list stays, also after an app restart', () async {
      await composer('copilot').loadSlashCommands();
      await settle();
      daemon.failure = 'timeout';

      final reopened = composer('copilot')..type('/');
      await settle();
      expect(reopened.shown, ['/fleet', '/review-pr']);

      actions.SlashCommandsCache.instance.forgetMemory();
      final restarted = composer('copilot')..type('/');
      await settle();
      expect(restarted.shown, ['/fleet', '/review-pr']);
    });

    test('a Copilot chat never shows the list saved for Claude', () async {
      await composer('claude').loadSlashCommands();
      await settle();
      daemon.failure = 'timeout';

      final copilot = composer('copilot')..type('/');
      await settle();
      expect(copilot.shown, isEmpty);
    });
  });

  test('a list the daemon emptied is empty after a restart too', () async {
    await composer('copilot').loadSlashCommands();
    daemon.lists.remove('copilot /code/app');
    await composer('copilot').loadSlashCommands();
    await settle();

    actions.SlashCommandsCache.instance.forgetMemory();
    daemon.failure = 'timeout';
    final restarted = composer('copilot')..type('/');
    await settle();
    expect(restarted.shown, isEmpty);
  });

  test('a saved list is asked for by its hash', () async {
    await composer('copilot').loadSlashCommands();
    await settle();
    final again = composer('copilot');
    await again.loadSlashCommands();
    expect(daemon.asked.last['known_hash'], 'hash of fleet,review-pr');
    again.type('/');
    expect(again.shown, ['/fleet', '/review-pr']);
  });

  group('what each screen asks for', () {
    test("a chat: the session's configured agent, machine and folder", () async {
      final chat = AgentChatModel()
        ..slashCommandRpc = daemon.call
        ..instanceData = <String, dynamic>{
          'agent_type_name': 'Copilot CLI',
          'session_config': {'agent': 'copilot'},
          'machine_id': 'mac',
          'project': '~/app',
          'home_dir': '/code',
        };
      await chat.loadSlashCommands();
      expect(daemon.asked.single, {'machine': 'mac', 'agent_type': 'copilot', 'cwd': '/code/app'});
      expect(chat.slashCommands.map((c) => c.command), ['/fleet', '/review-pr']);
    });

    test('a chat without a config: the agent its name gives', () {
      final chat = AgentChatModel()..instanceData = <String, dynamic>{'agent_type_name': 'Oh My Pi'};
      expect(chat.resolveSlashCommandAgentId(), 'omp');
    });

    test('a chat whose details are still loading lists nothing', () async {
      final chat = AgentChatModel()..slashCommandRpc = daemon.call;
      chat.filterSlashCommands('/');
      await settle();
      expect(chat.slashCommands, isEmpty);
      expect(daemon.asked, isEmpty);
    });

    test('the new-session sheet: the picked agent, machine and folder', () async {
      final sheet = NewSessionModel()
        ..slashCommandRpc = daemon.call
        ..machines = <dynamic>[
          {'machine_id': 'mac', 'home_dir': '/code'},
        ]
        ..selectedMachineId = 'mac'
        ..selectedAgentType = 'copilot';
      sheet.directoryController.text = '~/app';
      await sheet.loadSlashCommands();
      expect(daemon.asked.single, {'machine': 'mac', 'agent_type': 'copilot', 'cwd': '/code/app'});
      expect(sheet.slashCommands.map((c) => c.command), ['/fleet', '/review-pr']);
    });

    test("an automation's session: its configured agent, else the one its name gives", () {
      Map<String, dynamic> session(String name, [String? agent]) => {
            'id': 's-1',
            'machine_id': 'mac',
            'project': '~/app',
            'agent_type_name': name,
            if (agent != null) 'session_config': {'agent': agent},
          };
      expect(automationSessionTargetFrom(session('Copilot CLI', 'copilot'))?.agent, 'copilot');
      expect(automationSessionTargetFrom(session('Pi'))?.agent, 'pi');
      expect(automationSessionTargetFrom(session('Claude Code'))?.agent, 'claude');
    });

    test('the automation prompt follows its agent and folder', () async {
      final prompt = MentionPromptController(
        controller: TextEditingController(),
        onStateChanged: () {},
        machineId: 'mac',
        projectPath: '/code/app',
      )..slashCommandRpc = daemon.call;
      prompt.start();
      await settle();
      expect(prompt.slashCommands.map((c) => c.command), contains('/ship'));

      prompt.updateContext(machineId: 'mac', projectPath: '/code/app', agentType: 'copilot');
      await settle();
      expect(prompt.slashCommands.map((c) => c.command), ['/fleet', '/review-pr']);
    });
  });
}
