/// Slash command definitions and default commands for different agent types.
/// Based on the vicoa-web implementation for consistency.

/// A command the app carries out itself instead of sending it to the agent.
enum AppCommand {
  model,
  effort,
  permissions,
  plan,
  usage,
  newSession('new'),
  fork,
  rename;

  const AppCommand([this._name]);
  final String? _name;

  String get command => '/${_name ?? name}';
}

/// Represents a slash command with its metadata
class SlashCommand {
  final String command;
  final String description;
  final String source; // 'default' or 'custom'
  /// 'command' or 'skill'. Lets a future Skills tab list skills separately;
  /// built-in defaults are plain commands unless flagged otherwise.
  final String kind;
  /// Text to insert on selection when it differs from `command` — Codex
  /// invokes skills with `$name` rather than `/name`. Null means insert the
  /// command itself.
  final String? insert;
  /// For these [description] is empty: it is localized where it is shown.
  final AppCommand? appCommand;

  const SlashCommand({
    required this.command,
    required this.description,
    this.source = 'default',
    this.kind = 'command',
    this.insert,
    this.appCommand,
  });

  SlashCommand.app(AppCommand this.appCommand)
      : command = appCommand.command,
        description = '',
        source = 'default',
        kind = 'command',
        insert = null;

  bool get isSkill => kind == 'skill';

  /// Creates a SlashCommand from a map (typically from API response)
  factory SlashCommand.fromMap(Map<String, dynamic> map) {
    String name = map['name']?.toString() ?? map['command']?.toString() ?? '';
    // Ensure command starts with '/'
    if (!name.startsWith('/')) {
      name = '/$name';
    }

    final insertRaw = map['insert']?.toString();
    return SlashCommand(
      command: name,
      description: map['description']?.toString() ?? '',
      source: map['source']?.toString() ?? 'custom',
      kind: map['kind']?.toString() == 'skill' ? 'skill' : 'command',
      insert: (insertRaw != null && insertRaw.isNotEmpty) ? insertRaw : null,
    );
  }

  /// Converts to a map for serialization
  Map<String, dynamic> toMap() {
    return {
      'name': command,
      'description': description,
      'source': source,
      'kind': kind,
      if (insert != null) 'insert': insert,
    };
  }

  @override
  bool operator ==(Object other) {
    if (identical(this, other)) return true;
    return other is SlashCommand && other.command == command;
  }

  @override
  int get hashCode => command.hashCode;
}

/// Claude Code's built-in commands that work in a session run by Vicoa: the ones
/// the CLI lists for one (v2.1.357), not those of its terminal UI.
const List<SlashCommand> _claudeCommands = [
  // Session / context
  SlashCommand(command: '/clear', description: 'Start a new conversation. Pass a name to label the previous conversation. Alias: /reset'),
  SlashCommand(command: '/compact', description: 'Free up context by summarizing the conversation. Optionally pass focus instructions'),
  SlashCommand(command: '/autocompact', description: 'Set how full the context gets before it is summarized automatically: auto, or a number of tokens'),
  SlashCommand(command: '/context', description: 'Visualize current context usage as a colored grid'),
  SlashCommand(command: '/recap', description: 'Generate a one-line summary of the current session on demand'),

  // Task / workflow
  SlashCommand(command: '/goal', description: 'Set a goal: Claude keeps working until the condition is met. No arg shows current goal; clear/stop removes it'),
  SlashCommand(command: '/loop', description: 'Run a prompt repeatedly while the session stays open. Omit interval for model self-pacing. Alias: /proactive'),
  SlashCommand(command: '/schedule', description: 'Create, update, list, or run routines on Anthropic-managed cloud infrastructure. Alias: /routines'),
  SlashCommand(command: '/batch', description: 'Skill. Orchestrate large-scale changes across a codebase in parallel across up to 30 independent units'),

  // Code review / analysis
  SlashCommand(command: '/review', description: 'Review a pull request locally. For deeper cloud-based review, use /code-review ultra'),
  SlashCommand(command: '/code-review', description: 'Skill. Review the current diff for bugs and cleanups. Pass --fix to apply, --comment to post as PR comments, or ultra for deep cloud review'),
  SlashCommand(command: '/simplify', description: 'Skill. Review changed code for cleanup opportunities and apply fixes (reuse, simplification, efficiency). Does not look for bugs — use /code-review for that'),
  SlashCommand(command: '/security-review', description: 'Analyze pending changes on the current branch for security vulnerabilities (injection, auth issues, data exposure)'),
  SlashCommand(command: '/ultrareview', description: 'Run a deep, multi-agent code review in a cloud sandbox. Alias for /code-review ultra'),
  SlashCommand(command: '/deep-research', description: 'Workflow. Fan out web searches on a question, fetch and cross-check sources, and synthesize a cited report'),

  // Development
  SlashCommand(command: '/run', description: "Skill. Launch and drive your project's app to see a change working in the running app. Requires v2.1.145+"),
  SlashCommand(command: '/verify', description: 'Skill. Confirm a code change does what it should by building, running, and observing the app. Requires v2.1.145+'),
  SlashCommand(command: '/debug', description: 'Skill. Enable debug logging for the current session and troubleshoot issues'),
  SlashCommand(command: '/fewer-permission-prompts', description: 'Skill. Scan transcripts for common read-only tool calls and add an allowlist to reduce permission prompts'),

  // Setup / configuration
  SlashCommand(command: '/init', description: 'Initialize project with a CLAUDE.md guide. Set CLAUDE_CODE_NEW_INIT=1 for interactive setup including skills, hooks, and personal memory'),
  SlashCommand(command: '/reload-plugins', description: 'Reload all active plugins to apply pending changes without restarting'),
  SlashCommand(command: '/reload-skills', description: 'Re-scan skill and command directories so new or changed skills become available. Added in v2.1.152'),
  SlashCommand(command: '/doctor', description: 'Check the Claude Code setup and fix issues'),
  SlashCommand(command: '/run-skill-generator', description: "Skill. Teach /run and /verify how to build and launch your project's app. Requires v2.1.145+"),

  // Information
  SlashCommand(command: '/insights', description: 'Generate a report analyzing your Claude Code sessions, including project areas, interaction patterns, and friction points'),
  SlashCommand(command: '/team-onboarding', description: 'Generate a team onboarding guide from your Claude Code usage history (past 30 days)'),
];

/// The only built-in OpenCode takes over ACP: it drops an unknown command
/// without a word.
const List<SlashCommand> _opencodeCommands = [
  SlashCommand(command: '/compact', description: 'Compact session'),
];

/// Empty for an agent we keep no list for: it reports its own commands once it
/// runs, and Codex's come from its machine.
List<SlashCommand> getDefaultCommands(String agentId) => switch (agentId) {
      'claude' => _claudeCommands,
      'opencode' => _opencodeCommands,
      _ => const [],
    };

/// On Claude and Codex a custom entry is a file the user wrote, so it keeps its
/// name. Any other agent reports its built-ins there, and ours replace those.
List<SlashCommand> withAppCommands(List<SlashCommand> commands, String agentId, Set<AppCommand> offered) {
  final customIsUsers = agentId == 'claude' || agentId == 'codex';
  final taken = {
    if (customIsUsers)
      for (final c in commands)
        if (c.source == 'custom') c.command,
  };
  final own = [
    for (final c in AppCommand.values)
      if (offered.contains(c) && !taken.contains(c.command)) SlashCommand.app(c),
  ];
  final ownNames = {for (final c in own) c.command};
  return [...own, ...commands.where((c) => !ownNames.contains(c.command))];
}

/// Merge default and custom commands, with custom commands overriding defaults
/// Custom commands with the same name as default commands will replace them
List<SlashCommand> mergeCommands(
  List<SlashCommand> defaultCommands,
  List<SlashCommand> customCommands,
) {
  // Preserve the preset order from defaultCommands.
  final result = List<SlashCommand>.from(defaultCommands);
  final Map<String, int> indexByCommand = {};

  for (var i = 0; i < result.length; i++) {
    indexByCommand[result[i].command] = i;
  }

  for (final cmd in customCommands) {
    // Preserve kind/insert so skills stay distinguishable downstream.
    final custom = SlashCommand(
      command: cmd.command,
      description: cmd.description,
      source: 'custom',
      kind: cmd.kind,
      insert: cmd.insert,
    );

    if (indexByCommand.containsKey(cmd.command)) {
      // Replace existing command while keeping its position.
      final idx = indexByCommand[cmd.command]!;
      result[idx] = custom;
    } else {
      // Append new custom commands after defaults in received order.
      indexByCommand[cmd.command] = result.length;
      result.add(custom);
    }
  }

  return result;
}
