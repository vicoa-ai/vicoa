/**
 * Default slash commands for different AI agents
 * These are built-in commands that are always available
 */

export interface SlashCommand {
  command: string;
  description: string;
  source?: 'default' | 'custom';
  /**
   * Whether this entry is a plain slash command or an installed skill. Built-in
   * defaults omit it (treated as 'command'); custom entries carry it so a
   * future Skills tab can list skills separately.
   */
  kind?: 'command' | 'skill';
  /**
   * Text to insert into the composer on selection when it differs from
   * `command` — Codex invokes skills with `$name` rather than `/name`.
   */
  insert?: string;
  /** Set on a command the composer runs itself: it is never sent to the agent. */
  action?: AppCommandAction;
}

export type AgentType = 'claude' | 'codex' | 'opencode';

export type AppCommandAction = 'model' | 'effort' | 'permissions' | 'plan' | 'usage' | 'new' | 'fork' | 'rename';

export const APP_COMMANDS: readonly (SlashCommand & { action: AppCommandAction })[] = [
  { command: '/model', description: 'Choose the model for this session', source: 'default', action: 'model' },
  { command: '/effort', description: 'Choose how much effort the model puts in', source: 'default', action: 'effort' },
  { command: '/permissions', description: 'Choose the permission mode', source: 'default', action: 'permissions' },
  { command: '/plan', description: 'Switch to Plan mode', source: 'default', action: 'plan' },
  { command: '/usage', description: 'Show context and rate limit usage', source: 'default', action: 'usage' },
  { command: '/new', description: 'Start a new session in this project', source: 'default', action: 'new' },
  { command: '/fork', description: 'Continue this conversation in a new session', source: 'default', action: 'fork' },
  { command: '/rename', description: 'Rename this session', source: 'default', action: 'rename' },
];

/**
 * On Claude and Codex a custom entry is a file the user wrote, so it keeps its
 * name. Any other agent reports its built-ins there, and ours replace those.
 */
export function withAppCommands(
  commands: SlashCommand[],
  agentType: string,
  offered: (action: AppCommandAction) => boolean,
): SlashCommand[] {
  const customIsUsers = agentType === 'claude' || agentType === 'codex';
  const taken = new Set(
    commands.filter(({ source }) => customIsUsers && source === 'custom').map(({ command }) => command),
  );
  const own = APP_COMMANDS.filter(({ command, action }) => offered(action) && !taken.has(command));
  const ownNames = new Set(own.map(({ command }) => command));
  return [...own, ...commands.filter(({ command }) => !ownNames.has(command))];
}

/**
 * Claude Code's built-in slash commands that work in a session run by Vicoa:
 * the ones the CLI lists in the answer to the `initialize` control request
 * (v2.1.357). Those of its terminal UI (`/export`, `/tasks`, `/help`, …) are
 * not among them.
 */
export const CLAUDE_CODE_COMMANDS: SlashCommand[] = [
  // --- Session / context ---
  { command: '/clear', description: 'Start a new conversation. Pass a name to label the previous conversation. Alias: /reset', source: 'default' },
  { command: '/compact', description: 'Free up context by summarizing the conversation. Optionally pass focus instructions', source: 'default' },
  { command: '/autocompact', description: 'Set how full the context gets before it is summarized automatically: auto, or a number of tokens', source: 'default' },
  { command: '/context', description: 'Visualize current context usage as a colored grid', source: 'default' },
  { command: '/recap', description: 'Generate a one-line summary of the current session on demand', source: 'default' },

  // --- Task / workflow ---
  { command: '/goal', description: 'Set a goal: Claude keeps working until the condition is met. No arg shows current goal; clear/stop removes it', source: 'default' },
  { command: '/loop', description: 'Run a prompt repeatedly while the session stays open. Omit interval for model self-pacing. Alias: /proactive', source: 'default' },
  { command: '/schedule', description: 'Create, update, list, or run routines on Anthropic-managed cloud infrastructure. Alias: /routines', source: 'default' },
  { command: '/batch', description: 'Skill. Orchestrate large-scale changes across a codebase in parallel across up to 30 independent units', source: 'default' },

  // --- Code review / analysis ---
  { command: '/review', description: 'Review a pull request locally. For deeper cloud-based review, use /code-review ultra', source: 'default' },
  { command: '/code-review', description: 'Skill. Review the current diff for bugs and cleanups. Pass --fix to apply, --comment to post as PR comments, or ultra for deep cloud review', source: 'default' },
  { command: '/simplify', description: 'Skill. Review changed code for cleanup opportunities and apply fixes (reuse, simplification, efficiency). Does not look for bugs — use /code-review for that', source: 'default' },
  { command: '/security-review', description: 'Analyze pending changes on the current branch for security vulnerabilities (injection, auth issues, data exposure)', source: 'default' },
  { command: '/ultrareview', description: 'Run a deep, multi-agent code review in a cloud sandbox. Alias for /code-review ultra', source: 'default' },
  { command: '/deep-research', description: 'Workflow. Fan out web searches on a question, fetch and cross-check sources, and synthesize a cited report', source: 'default' },

  // --- Development ---
  { command: '/run', description: 'Skill. Launch and drive your project\'s app to see a change working in the running app. Requires v2.1.145+', source: 'default' },
  { command: '/verify', description: 'Skill. Confirm a code change does what it should by building, running, and observing the app. Requires v2.1.145+', source: 'default' },
  { command: '/debug', description: 'Skill. Enable debug logging for the current session and troubleshoot issues', source: 'default' },
  { command: '/fewer-permission-prompts', description: 'Skill. Scan transcripts for common read-only tool calls and add an allowlist to reduce permission prompts', source: 'default' },

  // --- Setup / configuration ---
  { command: '/init', description: 'Initialize project with a CLAUDE.md guide. Set CLAUDE_CODE_NEW_INIT=1 for interactive setup including skills, hooks, and personal memory', source: 'default' },
  { command: '/reload-plugins', description: 'Reload all active plugins to apply pending changes without restarting', source: 'default' },
  { command: '/reload-skills', description: 'Re-scan skill and command directories so new or changed skills become available. Added in v2.1.152', source: 'default' },
  { command: '/doctor', description: 'Check the Claude Code setup and fix issues', source: 'default' },
  { command: '/run-skill-generator', description: 'Skill. Teach /run and /verify how to build and launch your project\'s app. Requires v2.1.145+', source: 'default' },

  // --- Information ---
  { command: '/insights', description: 'Generate a report analyzing your Claude Code sessions, including project areas, interaction patterns, and friction points', source: 'default' },
  { command: '/team-onboarding', description: 'Generate a team onboarding guide from your Claude Code usage history (past 30 days)', source: 'default' },
];

/**
 * The only built-in OpenCode takes over ACP: it drops an unknown command
 * without a word.
 */
export const OPENCODE_COMMANDS: SlashCommand[] = [
  { command: '/compact', description: 'Compact session', source: 'default' },
];

/**
 * Empty for an agent we keep no list for: it reports its own commands once it
 * runs, and Codex's come from its machine (`scan_codex_commands`).
 */
export function getDefaultCommands(agentId: string): SlashCommand[] {
  switch (agentId) {
    case 'claude':
      return CLAUDE_CODE_COMMANDS;
    case 'opencode':
      return OPENCODE_COMMANDS;
    default:
      return [];
  }
}

/**
 * Merge default and custom commands, maintaining default order and appending custom commands
 */
export function mergeCommands(
  defaultCommands: SlashCommand[],
  customCommands: SlashCommand[]
): SlashCommand[] {
  const defaultCommandNames = new Set(defaultCommands.map((cmd) => cmd.command));

  // Start with all default commands in their original order
  const result = [...defaultCommands];

  // Append only custom commands that don't override default ones. Preserve the
  // custom entry's kind/insert so skills stay distinguishable downstream.
  customCommands.forEach((cmd) => {
    if (!defaultCommandNames.has(cmd.command)) {
      result.push({ ...cmd, source: 'custom' });
    }
  });

  return result;
}
