import 'package:flutter/material.dart';
import 'dart:async';

import '/constants/slash_commands.dart';
import '/custom_code/actions/index.dart' as actions;
import '/custom_code/actions/rpc_file_index.dart' show RpcCaller;

@immutable
class SlashCommandScope {
  const SlashCommandScope({required this.agentId, this.machineId, this.projectPath});

  final String agentId;
  final String? machineId;
  final String? projectPath;

  String get key => [agentId, machineId ?? '', projectPath ?? ''].join('\n');
}

/// Shared slash-command state + load/filter/insert behavior for a composer.
mixin SlashCommandMixin {
  List<SlashCommand> slashCommands = const [];
  List<SlashCommand> filteredSlashCommands = [];
  bool showSlashCommandSuggestions = false;

  String? _listedScopeKey;
  final Set<String> _scopesBeingRead = {};

  bool _slashWordOpen = false;

  @visibleForTesting
  RpcCaller? slashCommandRpc;

  TextEditingController get slashCommandTextController;
  VoidCallback? get slashCommandOnStateChanged;

  /// Catalog id of the agent whose commands to list (see `commandAgentId`), or
  /// null while it isn't known: nothing is listed then.
  String? resolveSlashCommandAgentId();

  /// The machine whose daemon lists them, or null to read the CLI-synced DB
  /// copy instead.
  String? resolveSlashCommandMachineId();

  /// Absolute path of the project's folder. Without it only Claude and Codex have
  /// commands of their own to list.
  String? resolveSlashCommandProjectPath();

  /// The app's own commands this composer can carry out now.
  Set<AppCommand> resolveAppCommands() => const {};

  List<SlashCommand> get _allCommands => withAppCommands(slashCommands, resolveSlashCommandAgentId() ?? '', resolveAppCommands());

  AppCommand? typedAppCommand(String message) {
    final typed = message.trim();
    for (final command in _allCommands) {
      if (command.command == typed) return command.appCommand;
    }
    return null;
  }

  SlashCommandScope? get _currentScope {
    final agentId = resolveSlashCommandAgentId();
    if (agentId == null || agentId.isEmpty) return null;
    return SlashCommandScope(agentId: agentId, machineId: resolveSlashCommandMachineId(), projectPath: resolveSlashCommandProjectPath());
  }

  /// List the current agent's commands: the built-in and saved ones at once,
  /// then what its machine answers now.
  Future<void> loadSlashCommands() async {
    final scope = _currentScope;
    if (scope?.key != _listedScopeKey) {
      _listedScopeKey = scope?.key;
      showSlashCommandSuggestions = false;
      _list(scope == null ? const [] : _withDefaults(scope, actions.SlashCommandsCache.instance.readFromMemory(scope.key)));
    }
    if (scope != null) await _readAgain(scope);
  }

  List<SlashCommand> _withDefaults(SlashCommandScope scope, List<SlashCommand>? custom) =>
      mergeCommands(getDefaultCommands(scope.agentId), custom ?? const []);

  /// Rows already on screen stay until the next keystroke, so they don't move
  /// under a finger.
  void _list(List<SlashCommand> commands) {
    slashCommands = commands;
    if (_slashWordOpen && !showSlashCommandSuggestions) filterSlashCommands(slashCommandTextController.text);
  }

  Future<void> _readAgain(SlashCommandScope scope) async {
    if (!_scopesBeingRead.add(scope.key)) return;
    final cache = actions.SlashCommandsCache.instance;
    void list(List<SlashCommand> custom) {
      if (scope.key == _listedScopeKey) _list(_withDefaults(scope, custom));
    }

    try {
      final wasInMemory = cache.readFromMemory(scope.key) != null;
      final saved = await cache.read(scope.key);
      if (saved != null && !wasInMemory) list(saved);

      final savedHash = saved == null ? null : await cache.readHash(scope.key);
      final fetch = await actions.fetchSlashCommands(
        agentType: scope.agentId,
        machineId: scope.machineId,
        projectPath: scope.projectPath,
        knownHash: savedHash,
        call: slashCommandRpc,
      );
      final fetched = fetch.commands;
      if (fetched == null) return;
      // The DB copy is one list per agent for all machines and projects, and
      // empty when offline, so it never replaces a daemon's list.
      final fromDaemon = fetch.source == actions.SlashCommandsSource.rpc;
      final savedFromDaemon = savedHash != null;
      if (!fromDaemon && (fetched.isEmpty || savedFromDaemon)) return;
      unawaited(cache.write(scope.key, fetched, hash: fromDaemon ? fetch.hash : null));
      list(fetched);
    } catch (e) {
      debugPrint('Error loading slash commands: $e');
    } finally {
      _scopesBeingRead.remove(scope.key);
    }
  }

  /// Filter slash commands based on current input text.
  void filterSlashCommands(String text) {
    final input = text.trimLeft();
    if (!input.startsWith('/')) {
      hideSlashCommandSuggestions();
      slashCommandOnStateChanged?.call();
      return;
    }

    if (!_slashWordOpen) {
      unawaited(loadSlashCommands());
      _slashWordOpen = true;
    }

    final commandPart = input.substring(1).split(' ').first.toLowerCase();
    filteredSlashCommands = _allCommands.where((cmd) {
      final commandName = cmd.command.startsWith('/')
          ? cmd.command.substring(1).toLowerCase()
          : cmd.command.toLowerCase();
      return commandName.startsWith(commandPart);
    }).toList();
    showSlashCommandSuggestions = filteredSlashCommands.isNotEmpty;
    slashCommandOnStateChanged?.call();
  }

  void hideSlashCommandSuggestions() {
    _slashWordOpen = false;
    showSlashCommandSuggestions = false;
    filteredSlashCommands = [];
  }

  /// Insert a slash command into the bound text controller, swapping just the
  /// command word at the cursor for `/<name>` and dismissing the popup. Any
  /// draft text after the command is preserved — symmetric with
  /// [FileMentionMixin.insertFileMention] so the two affordances feel the
  /// same.
  void insertSlashCommand(String commandName, {String? insertText}) {
    // A Codex skill inserts `$name` verbatim (via [insertText]); everything
    // else inserts `/name`.
    final command = (insertText != null && insertText.isNotEmpty)
        ? insertText
        : (commandName.startsWith('/') ? commandName : '/$commandName');
    _replaceSlashWord(command);
  }

  void removeSlashCommand() => _replaceSlashWord('');

  void _replaceSlashWord(String command) {
    final text = slashCommandTextController.text;
    final selection = slashCommandTextController.selection;
    final cursorPos = selection.isValid && selection.baseOffset >= 0
        ? selection.baseOffset.clamp(0, text.length)
        : text.length;

    // Look back for the slash that opens the current command word. Panel
    // visibility already guarantees text starts with '/' (after any leading
    // whitespace), so this mirrors insertFileMention's '@' lookup.
    final slashIndex =
        cursorPos > 0 ? text.lastIndexOf('/', cursorPos - 1) : -1;
    if (slashIndex == -1) return;

    // Replace from slashIndex through the current word (up to the next
    // whitespace or end of text) — keeps any draft text after the command.
    int wordEnd = cursorPos;
    while (wordEnd < text.length) {
      final ch = text[wordEnd];
      if (ch == ' ' || ch == '\n' || ch == '\t') break;
      wordEnd++;
    }

    final beforeSlash = text.substring(0, slashIndex);
    var afterWord = text.substring(wordEnd);
    if (command.isEmpty && afterWord.startsWith(' ')) afterWord = afterWord.substring(1);
    final needsSpace = command.isNotEmpty &&
        (afterWord.isEmpty ||
            (afterWord[0] != ' ' && afterWord[0] != '\n' && afterWord[0] != '\t'));
    final separator = needsSpace ? ' ' : '';
    final newText = '$beforeSlash$command$separator$afterWord';
    final newCursorPos =
        beforeSlash.length + command.length + separator.length;

    slashCommandTextController.text = newText;
    slashCommandTextController.selection = TextSelection.fromPosition(
      TextPosition(offset: newCursorPos),
    );
    hideSlashCommandSuggestions();
    slashCommandOnStateChanged?.call();
  }
}
