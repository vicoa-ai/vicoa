import { describe, expect, it } from 'vitest';

import {
  AGENT_CHARACTERS,
  AVATAR_BACKGROUNDS,
  agentBackground,
  agentCharacter,
  unusedCharacter,
} from '@/lib/agent-characters';

describe('agentCharacter', () => {
  it('gives an agent that picked none the same one every time', () => {
    const given = agentCharacter('2f6c');
    expect(agentCharacter('2f6c')).toBe(given);
    expect(agentCharacter('2f6c', 'not drawn yet')).toBe(given);
  });

  it('keeps the one that was picked', () => {
    for (const { id } of AGENT_CHARACTERS) expect(agentCharacter('2f6c', id).id).toBe(id);
  });
});

describe('agentBackground', () => {
  it('falls back to the one the character is drawn for', () => {
    const [character] = AGENT_CHARACTERS;
    expect(agentBackground(character, 'lilac')).toBe('lilac');
    expect(agentBackground(character, '#ff0000')).toBe(character.background);
    expect(agentBackground(character)).toBe(character.background);
  });
});

describe('the drawings', () => {
  it('are 24, each with an id of its own and a background that exists', () => {
    expect(new Set(AGENT_CHARACTERS.map(({ id }) => id)).size).toBe(24);
    for (const { background } of AGENT_CHARACTERS) expect(AVATAR_BACKGROUNDS).toHaveProperty(background);
  });
});

describe('unusedCharacter', () => {
  it('picks one no other agent has while there is one', () => {
    const [last, ...others] = AGENT_CHARACTERS;
    const taken = new Set(others.map(({ id }) => id));
    expect(unusedCharacter(taken, () => 0.99)).toBe(last);
    expect(AGENT_CHARACTERS).toContain(unusedCharacter(new Set([...taken, last.id]), () => 0.5));
  });
});
