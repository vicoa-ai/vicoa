import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import {
  agentsBefore,
  loadPickedSettings,
  pickedAfterRetrieve,
  runWithFor,
  runWithOf,
  savePickedSettings,
  settingsOnTheirWay,
  sinceAgentSwitch,
  takesRunWith,
} from './run-with';

let clock = 0;

function message(sender: 'user' | 'agent', metadata: Record<string, unknown> | null = null, id?: string): MessageResponse {
  clock += 1;
  const stamp = `2026-12-27T10:00:${String(clock).padStart(2, '0')}Z`;
  return {
    id: id ?? `m${clock}`,
    content: 'hello',
    sender_type: sender,
    created_at: stamp,
    requires_user_input: false,
    message_metadata: metadata,
  };
}

const ask = (settings: Record<string, unknown>, queue?: Record<string, unknown>) =>
  message('user', { run_with: settings, ...(queue ? { queue } : {}) });

beforeEach(() => {
  clock = 0;
});

describe('runWithOf', () => {
  it('reads what a message asks for and what that replaces', () => {
    expect(runWithOf(ask({ model: 'fable', replaces: { model: 'opus' } }))).toEqual({
      model: 'fable',
      replaces: { model: 'opus' },
    });
  });

  it('is null when the agent it asks for could not start', () => {
    expect(runWithOf(ask({ agent: 'codex', failed: true, replaces: { agent: 'claude' } }))).toBeNull();
  });

  it.each([null, {}, { run_with: null }, { run_with: 'opus' }, { run_with: { replaces: { model: 'opus' } } }])(
    'is null for %j',
    (metadata) => {
      expect(runWithOf(message('user', metadata))).toBeNull();
    },
  );
});

describe('takesRunWith', () => {
  it('needs the runner to say so', () => {
    expect(takesRunWith({ session_config: { takes_run_with: true } })).toBe(true);
    expect(takesRunWith({ session_config: { model: 'opus' } })).toBe(false);
    expect(takesRunWith({ session_config: null })).toBe(false);
    expect(takesRunWith(null)).toBe(false);
  });
});

describe('runWithFor', () => {
  const claude = { agent: 'claude', model: 'opus', effort: 'high', mode: 'plan' };
  const codex = { agent: 'codex', model: 'gpt', effort: 'low', mode: 'readOnly' };

  it('sends only what differs, with the value it replaces', () => {
    expect(runWithFor({ ...claude, effort: 'max' }, claude, {})).toEqual({
      effort: 'max',
      replaces: { effort: 'high' },
    });
  });

  it('counts what is already on its way', () => {
    expect(runWithFor({ ...claude, effort: 'max' }, claude, { effort: 'max' })).toBeNull();
    expect(runWithFor(claude, claude, { effort: 'max' })).toEqual({ effort: 'high', replaces: { effort: 'max' } });
  });

  it('is null when nothing differs', () => {
    expect(runWithFor(claude, claude, {})).toBeNull();
  });

  it('leaves out an old value nobody knows', () => {
    expect(runWithFor(claude, { agent: 'claude', effort: 'high' }, {})).toEqual({ model: 'opus', replaces: {} });
  });

  it('sends all settings of another agent, and all it replaces', () => {
    expect(runWithFor(codex, claude, {})).toEqual({ ...codex, replaces: claude });
  });

  it('leaves the model to an agent that picks its own', () => {
    expect(runWithFor({ agent: 'opencode', model: 'default', mode: 'build' }, claude, {})).toEqual({
      agent: 'opencode',
      mode: 'build',
      replaces: claude,
    });
  });

  it('asks for the agent again while it is on its way', () => {
    expect(runWithFor(codex, claude, codex)).toEqual({ ...codex, replaces: claude });
  });

  it('goes back to the running agent while another is on its way', () => {
    expect(runWithFor(claude, claude, codex)).toEqual({ ...claude, replaces: codex });
  });
});

describe('settingsOnTheirWay', () => {
  it('counts a sent message until the agent answers it', () => {
    const before = message('agent');
    const sent = ask({ model: 'fable' });
    expect(settingsOnTheirWay([before, sent])).toEqual({ model: 'fable' });
    expect(settingsOnTheirWay([sent, message('agent')])).toEqual({});
  });

  it('counts waiting messages while a turn runs, the last one winning', () => {
    const messages = [
      message('user'),
      ask({ model: 'fable', effort: 'high' }, { status: 'queued' }),
      ask({ effort: 'max' }, { status: 'queued' }),
      message('agent'),
    ];
    expect(settingsOnTheirWay(messages)).toEqual({ model: 'fable', effort: 'max' });
  });

  it('ignores a cancelled message', () => {
    expect(settingsOnTheirWay([ask({ model: 'fable' }, { status: 'cancelled' })])).toEqual({});
  });

  it('keeps the change of a steered message until the next turn has been answered', () => {
    const turn = [message('user'), message('agent'), ask({ model: 'fable' }, { status: 'consumed', steered: true }), message('agent')];
    expect(settingsOnTheirWay(turn)).toEqual({ model: 'fable' });
    const next = message('user');
    expect(settingsOnTheirWay([...turn, next])).toEqual({ model: 'fable' });
    expect(settingsOnTheirWay([...turn, next, message('agent')])).toEqual({});
  });

  it('goes by when the agent took a message, not when it was written', () => {
    const queued = ask({ model: 'fable' }, { status: 'consumed', consumed_at: '2026-12-27T10:00:30Z' });
    expect(settingsOnTheirWay([queued, message('agent')])).toEqual({ model: 'fable' });
  });

  it('counts a message that is still being sent whatever the clocks say', () => {
    const sending = message('user', { run_with: { model: 'fable' } }, 'optimistic-1');
    expect(settingsOnTheirWay([sending, message('agent')])).toEqual({ model: 'fable' });
  });
});

describe('settingsOnTheirWay to another agent', () => {
  const toCodex = { agent: 'codex', model: 'gpt', replaces: { agent: 'claude', model: 'opus', effort: 'high' } };

  it('are only what the message that switches says', () => {
    const messages = [
      ask({ model: 'fable', effort: 'max' }, { status: 'queued' }),
      ask(toCodex, { status: 'queued' }),
      ask({ effort: 'low' }, { status: 'queued' }),
    ];
    expect(settingsOnTheirWay(messages)).toEqual({ agent: 'codex', model: 'gpt', effort: 'low' });
  });

  it('are gone once the agent could not start', () => {
    expect(settingsOnTheirWay([ask({ ...toCodex, failed: true })])).toEqual({});
  });
});

describe('a chat that had several agents', () => {
  const claude = { agent: 'claude', model: 'opus', mode: 'acceptEdits' };
  const codex = { agent: 'codex', model: 'gpt', mode: 'ask' };
  const toCodex = () => ask({ ...codex, replaces: claude });

  it('knows what each agent ran with when it was left', () => {
    const left = agentsBefore([toCodex(), message('agent'), ask({ agent: 'claude', replaces: codex })]);
    expect(Object.fromEntries(left)).toEqual({
      claude: { settings: claude, modeAfter: 'ask' },
      codex: { settings: codex, modeAfter: undefined },
    });
  });

  it('leaves out what did not happen', () => {
    const cancelled = ask({ ...codex, replaces: claude }, { status: 'cancelled' });
    const failed = ask({ ...codex, failed: true, replaces: claude });
    expect(agentsBefore([cancelled, failed]).size).toBe(0);
  });

  it('finds the part the running agent answered', () => {
    const messages = [message('user'), message('agent'), toCodex(), message('agent')];
    expect(sinceAgentSwitch(messages, 'codex')).toEqual(messages.slice(2));
    expect(sinceAgentSwitch(messages, 'claude')).toEqual(messages);
  });
});

describe('pickedAfterRetrieve', () => {
  const asked = { model: 'fable', effort: 'high', replaces: { model: 'opus', effort: 'low' } };

  it('keeps what the message asked for, under anything picked since', () => {
    expect(pickedAfterRetrieve(asked, {})).toEqual({ model: 'fable', effort: 'high' });
    expect(pickedAfterRetrieve(asked, { effort: 'max' })).toEqual({ model: 'fable', effort: 'max' });
  });

  it('gives way to another agent picked since', () => {
    expect(pickedAfterRetrieve(asked, { agent: 'codex', model: 'gpt' })).toEqual({ agent: 'codex', model: 'gpt' });
  });
});

describe('picked settings in storage', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('come back per session, and go when nothing is picked', () => {
    savePickedSettings('a', { model: 'fable' });
    expect(loadPickedSettings('a')).toEqual({ model: 'fable' });
    expect(loadPickedSettings('b')).toEqual({});
    savePickedSettings('a', {});
    expect(loadPickedSettings('a')).toEqual({});
  });
});
