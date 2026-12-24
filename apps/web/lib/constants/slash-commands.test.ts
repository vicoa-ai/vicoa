import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_COMMANDS,
  CLAUDE_CODE_COMMANDS,
  mergeCommands,
  withAppCommands,
  type AppCommandAction,
  type SlashCommand,
} from './slash-commands';

const builtIn = (command: string): SlashCommand => ({ command, description: '', source: 'default' });
const custom = (command: string): SlashCommand => ({ command, description: 'custom', source: 'custom' });
const only = (...actions: AppCommandAction[]) => (action: AppCommandAction) => actions.includes(action);
const names = (commands: SlashCommand[]) => commands.map(({ command }) => command);

describe('withAppCommands', () => {
  it('puts the commands the composer can run first', () => {
    const commands = withAppCommands([builtIn('/clear')], 'claude', only('rename', 'model'));
    expect(names(commands)).toEqual(['/model', '/rename', '/clear']);
    expect(commands.map(({ action }) => action)).toEqual(['model', 'rename', undefined]);
  });

  it("replaces an agent's own command of the same name", () => {
    const reported = mergeCommands([], [custom('/model'), custom('/models')]);
    const commands = withAppCommands(reported, 'cursor', only('model'));
    expect(names(commands)).toEqual(['/model', '/models']);
    expect(commands[0].action).toBe('model');
  });

  it("leaves an agent's command alone when the composer can't run ours", () => {
    expect(withAppCommands([custom('/model')], 'cursor', only())).toEqual([custom('/model')]);
  });

  it.each(['claude', 'codex'])("keeps a user's own %s command named like ours", (agent) => {
    const commands = withAppCommands([builtIn('/clear'), custom('/plan')], agent, only('model', 'plan'));
    expect(names(commands)).toEqual(['/model', '/clear', '/plan']);
    expect(commands[2].action).toBeUndefined();
  });

  it('has one command per action', () => {
    expect(new Set(APP_COMMANDS.map(({ action }) => action)).size).toBe(APP_COMMANDS.length);
    expect(new Set(names([...APP_COMMANDS])).size).toBe(APP_COMMANDS.length);
  });
});

describe("the mobile app's lists", () => {
  const dart = readFileSync(join(process.cwd(), '../mobile/lib/constants/slash_commands.dart'), 'utf8');
  const between = (start: string, end: string) => dart.split(start)[1].split(end)[0];

  it('has the same app commands', () => {
    const values = between('enum AppCommand {', ';').split(',').map((value) => value.trim());
    const commands = values.map((value) => `/${/\('(.+)'\)/.exec(value)?.[1] ?? value}`);
    expect(commands).toEqual(names([...APP_COMMANDS]));
  });

  it('has the same Claude commands', () => {
    const commands = [...between('_claudeCommands = [', '\n];').matchAll(/command: '([^']+)'/g)].map(([, name]) => name);
    expect(commands).toEqual(names(CLAUDE_CODE_COMMANDS));
  });
});
