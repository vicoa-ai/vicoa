import { describe, expect, it } from 'vitest';
import type { CatalogAgent } from '@/lib/agent-catalog';
import { describeRun, describeRunChange } from './setting-change-line';

const agent: CatalogAgent = {
  id: 'a',
  label: 'A',
  models: [
    { id: 'opus', label: 'Opus' },
    { id: 'fable', label: 'Fable' },
    { id: 'pro-low', label: 'Pro (Low)', family: 'pro', family_label: 'Pro', effort: 'low' },
    { id: 'pro-high', label: 'Pro (High)', family: 'pro', family_label: 'Pro', effort: 'high' },
  ],
};

describe('describeRunChange', () => {
  it('puts a model and its effort in one line', () => {
    expect(describeRunChange({ from: { model: 'opus', effort: 'high' }, to: { model: 'fable', effort: 'max' } }, agent)).toEqual({
      changes: 'model',
      from: 'Opus High',
      to: 'Fable Max',
    });
  });

  it('leaves out what stays the same', () => {
    expect(describeRunChange({ from: { model: 'opus' }, to: { model: 'fable' } }, agent)).toEqual({
      changes: 'model',
      from: 'Opus',
      to: 'Fable',
    });
    expect(describeRunChange({ from: { effort: 'max' }, to: { effort: 'medium' } }, agent)).toEqual({
      changes: 'effort',
      from: 'Effort Max',
      to: 'Medium',
    });
  });

  it('calls a switch between the ids of one model a change of effort', () => {
    expect(describeRunChange({ from: { model: 'pro-low' }, to: { model: 'pro-high' } }, agent)).toEqual({
      changes: 'effort',
      from: 'Effort Low',
      to: 'High',
    });
  });

  it('says only the new value when the old one is unknown', () => {
    expect(describeRunChange({ from: {}, to: { model: 'fable' } }, agent)).toEqual({
      changes: 'model',
      from: null,
      to: 'Switched to Fable',
    });
    expect(describeRunChange({ from: {}, to: { effort: 'max' } }, agent)).toEqual({
      changes: 'effort',
      from: null,
      to: 'Effort set to Max',
    });
  });

  it('has nothing to say about a permission mode', () => {
    expect(describeRunChange({ from: { mode: 'default' }, to: { mode: 'plan' } }, agent)).toBeNull();
  });
});

describe('describeRun', () => {
  it('says what an agent was switched to with, as far as that is known', () => {
    expect(describeRun({ agent: 'a', model: 'fable', effort: 'max' }, agent)).toBe('Fable Max');
    expect(describeRun({ agent: 'a', model: 'pro-low' }, agent)).toBe('Pro Low');
    expect(describeRun({ agent: 'a' }, agent)).toBe('');
  });
});
