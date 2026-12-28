import { describe, expect, it } from 'vitest';

import { whatDeletingAgentDoes } from './agent-delete';

describe('whatDeletingAgentDoes', () => {
  it.each([
    [0, 'This also deletes its instructions and memory.'],
    [1, 'This also deletes its instructions and memory, and pauses its automation.'],
    [2, 'This also deletes its instructions and memory, and pauses its 2 automations.'],
  ])('with %i automations', (automations, text) => {
    expect(whatDeletingAgentDoes(automations)).toBe(text);
  });
});
