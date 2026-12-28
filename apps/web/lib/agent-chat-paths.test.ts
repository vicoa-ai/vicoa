import { describe, expect, it } from 'vitest';

import { agentHomeOf } from '@/lib/agent-chat-paths';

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
