import { describe, expect, it } from 'vitest';

import { agentChatPath, agentHomeOf, agentNewChatPath, agentSettingsPath } from '@/lib/agent-chat-paths';

describe('agentHomeOf', () => {
  it.each([
    ['~/vicoa/agents/scout', null],
    ['~/vicoa/agents/scout/', '/Users/ada'],
    ['/Users/ada/vicoa/agents/scout/notes', '/Users/ada'],
    ['/home/ada/vicoa/agents/scout', null],
    ['C:\\Users\\ada\\vicoa\\agents\\scout', 'C:\\Users\\ada'],
  ])('%s with home %s is the folder of scout', (path, homeDir) => {
    expect(agentHomeOf(path, homeDir)).toBe('~/vicoa/agents/scout');
  });

  it.each([
    [null, '/Users/ada'],
    ['~/vicoa/agents', '/Users/ada'],
    ['~/code/shop', '/Users/ada'],
    ['~/code/vicoa/agents/scout', '/Users/ada'],
    ['/Users/ada/code/vicoa/agents/scout', '/Users/ada'],
  ])('%s with home %s is no agent folder', (path, homeDir) => {
    expect(agentHomeOf(path, homeDir)).toBeNull();
  });
});

describe('the page of an agent', () => {
  it.each([
    [null, '/dashboard/agents/p1/chat'],
    ['s1', '/dashboard/sessions/s1'],
  ])('is its chat, begun or not (%s), and its settings are beside that', (chat, path) => {
    const profile = { id: 'p1', chat_session_id: chat };
    expect(agentChatPath(profile)).toBe(path);
    expect(agentSettingsPath(profile)).toBe(`${path}?panel=agent`);
  });

  it('starts a new chat where the first one began', () => {
    expect(agentNewChatPath({ id: 'p1' })).toBe('/dashboard/agents/p1/chat?new=1');
  });
});
