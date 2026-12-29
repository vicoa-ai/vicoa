import { describe, expect, it } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import { buildEffortControlMessage, buildModelControlMessage } from '@/lib/session-config-utils';
import { buildAgentTypeControlMessage, buildPermissionModeRequestMessage } from '@/lib/session-control-messages';
import { isSettingControl, readSettingChanges } from './setting-changes';

function row(id: string, sender: 'user' | 'agent', content: string, metadata: Record<string, unknown> | null = null): MessageResponse {
  return { id, content, sender_type: sender, created_at: '', requires_user_input: false, message_metadata: metadata };
}
const user = (id: string, content = 'carry on', metadata?: Record<string, unknown>) => row(id, 'user', content, metadata);
const agent = (id: string, content = 'Done.') => row(id, 'agent', content);
const mode = (id: string, to: string, from?: string) => user(id, buildPermissionModeRequestMessage(to, to, from));

function read(messages: MessageResponse[]) {
  const { lines, hidden } = readSettingChanges(messages);
  return { lines: Object.fromEntries(lines), hidden: [...hidden] };
}

describe('readSettingChanges', () => {
  it('draws a line above the message that asked', () => {
    const asked = { model: 'fable', effort: 'max', replaces: { model: 'opus', effort: 'high' } };
    expect(read([user('1'), agent('2'), user('3', 'carry on', { run_with: asked })])).toEqual({
      lines: { 3: { from: { model: 'opus', effort: 'high' }, to: { model: 'fable', effort: 'max' } } },
      hidden: [],
    });
  });

  it('replaces the older switch message and its confirmation', () => {
    const messages = [user('1', buildModelControlMessage('fable', 'opus')), agent('2', 'Model changed to fable'), agent('3')];
    expect(read(messages)).toEqual({
      lines: { 1: { from: { model: 'opus' }, to: { model: 'fable' } } },
      hidden: ['1', '2'],
    });
  });

  it('finds the confirmation behind what the agent was saying', () => {
    const messages = [mode('1', 'plan', 'default'), agent('2', 'Still reading.'), agent('3', 'Permission mode changed to plan')];
    expect(read(messages).hidden).toEqual(['1', '3']);
  });

  it('keeps a failure, and a confirmation nobody asked for', () => {
    const messages = [
      agent('1', 'Model changed to fable'),
      user('2', buildModelControlMessage('fable')),
      agent('3', 'Failed to change model. Please try again or restart the session.'),
    ];
    expect(read(messages)).toEqual({ lines: { 2: { from: {}, to: { model: 'fable' } } }, hidden: ['2'] });
  });

  it('draws no line for a mode the session refused, and corrects the one after it', () => {
    const messages = [
      mode('1', 'bypassPermissions', 'default'),
      agent('2', 'Failed to change permission mode: Skip permissions is turned off.'),
      mode('3', 'plan', 'bypassPermissions'),
      agent('4', 'Permission mode changed to plan'),
    ];
    expect(read(messages)).toEqual({
      lines: { 3: { from: { mode: 'default' }, to: { mode: 'plan' } } },
      hidden: ['1', '3', '4'],
    });
  });

  it('draws nothing when the user goes back to the mode a refusal kept', () => {
    const messages = [
      mode('1', 'bypassPermissions', 'plan'),
      agent('2', 'Failed to change permission mode: no'),
      mode('3', 'plan', 'bypassPermissions'),
    ];
    expect(read(messages).lines).toEqual({});
  });

  it('follows the mode through refusals in a row', () => {
    const messages = [
      mode('1', 'bypassPermissions', 'default'),
      mode('2', 'auto', 'bypassPermissions'),
      agent('3', 'Failed to change permission mode: no'),
      agent('4', 'Failed to change permission mode: no'),
      mode('5', 'plan', 'auto'),
    ];
    expect(read(messages).lines).toEqual({ 5: { from: { mode: 'default' }, to: { mode: 'plan' } } });
  });

  it('keeps an agent sentence that only starts like a confirmation', () => {
    const messages = [user('1', buildEffortControlMessage('max')), agent('2', 'Effort changed to max, so I will read more files.')];
    expect(read(messages).hidden).toEqual(['1']);
  });

  it('makes one line of changes with nothing said between them', () => {
    const messages = [
      mode('1', 'plan', 'default'),
      agent('2', 'Permission mode changed to plan'),
      mode('3', 'auto', 'plan'),
      agent('4', 'Permission mode changed to auto'),
      user('5', 'go', { run_with: { model: 'fable', replaces: { model: 'opus' } } }),
    ];
    expect(read(messages)).toEqual({
      lines: { 1: { from: { mode: 'default', model: 'opus' }, to: { mode: 'auto', model: 'fable' } } },
      hidden: ['1', '2', '3', '4'],
    });
  });

  it('draws nothing for a change that was taken back', () => {
    expect(read([mode('1', 'plan', 'default'), mode('2', 'default', 'plan')])).toEqual({ lines: {}, hidden: ['1', '2'] });
  });

  it('starts a new line after a message', () => {
    expect(Object.keys(read([mode('1', 'plan', 'default'), user('2'), mode('3', 'default', 'plan')]).lines)).toEqual(['1', '3']);
  });

  it('shows the change of a steered message where the next turn starts', () => {
    const steered = { run_with: { model: 'fable', replaces: { model: 'opus' } }, queue: { status: 'consumed', steered: true } };
    const messages = [user('1'), user('2', 'also this', steered), agent('3'), user('4')];
    expect(read(messages).lines).toEqual({ 4: { from: { model: 'opus' }, to: { model: 'fable' } } });
  });

  it('reads the agent mode as a mode', () => {
    const messages = [user('1', buildAgentTypeControlMessage('plan', 'build')), agent('2', 'Agent changed to plan.')];
    expect(read(messages)).toEqual({ lines: { 1: { from: { mode: 'build' }, to: { mode: 'plan' } } }, hidden: ['1', '2'] });
  });
});

describe('a change of agent', () => {
  const claude = { agent: 'claude', model: 'opus', effort: 'high', mode: 'plan' };
  const codex = { agent: 'codex', model: 'gpt', effort: 'low', mode: 'readOnly' };
  const run = ({ agent, model, effort }: typeof claude) => ({ agent, model, effort });
  const toCodex = (id: string, extra?: Record<string, unknown>) =>
    user(id, 'your turn', { run_with: { ...codex, replaces: claude, ...extra } });

  it('draws one line with both agents, and says who each message is from', () => {
    const { lines, agents } = readSettingChanges([user('1'), agent('2'), toCodex('3'), agent('4')]);
    expect(Object.fromEntries(lines)).toEqual({ 3: { from: run(claude), to: run(codex) } });
    expect(Object.fromEntries(agents)).toEqual({ 1: 'claude', 2: 'claude', 3: 'codex', 4: 'codex' });
  });

  it('names nobody in a chat with one agent', () => {
    expect(readSettingChanges([user('1'), agent('2')]).agents.size).toBe(0);
  });

  it('is drawn once when several messages ask for it', () => {
    expect(Object.keys(read([toCodex('1'), toCodex('2'), agent('3')]).lines)).toEqual(['1']);
  });

  it('shows what a later message changes of the new agent', () => {
    const { lines } = read([toCodex('1'), toCodex('2', { effort: 'max' })]);
    expect(lines[2]).toEqual({ from: { effort: 'low' }, to: { effort: 'max' } });
  });

  it('does not join the line of a mode changed before it', () => {
    const { lines } = read([mode('1', 'plan', 'default'), toCodex('2')]);
    expect(lines).toEqual({
      1: { from: { mode: 'default' }, to: { mode: 'plan' } },
      2: { from: run(claude), to: run(codex) },
    });
  });

  it('is not drawn when the agent could not start', () => {
    const { lines, agents } = readSettingChanges([toCodex('1', { failed: true }), agent('2', "Couldn't switch to Codex.")]);
    expect([lines.size, agents.size]).toEqual([0, 0]);
  });
});

describe('isSettingControl', () => {
  it('is about changes of a setting only', () => {
    expect(isSettingControl(mode('1', 'plan'))).toBe(true);
    expect(isSettingControl(user('1', 'Stop current task. {"type":"control","setting":"interrupt"}'))).toBe(false);
    expect(isSettingControl(user('1', 'What does {"type":"control","setting":"model","value":"x"} do?'))).toBe(false);
  });
});
