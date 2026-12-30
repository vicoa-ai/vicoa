import { describe, expect, it } from 'vitest';
import { agentLineOf, agentReportOf, asUndone } from './agent-chat-messages';

const changed = (key: string, change: Record<string, unknown>) => ({
  message_metadata: { [key]: { agent_profile_id: 'scout', revision: 4, ...change } },
});
const words = (key: string, change: Record<string, unknown>) => {
  return agentLineOf(changed(key, change))?.words ?? null;
};

describe('agentLineOf', () => {
  it('says what changed in the memory', () => {
    const memory = (change: Record<string, unknown>) => words('agent_memory', change);
    expect(memory({ action: 'remember', line: 'Squash merges.' })).toBe('Saved to memory: Squash merges.');
    expect(memory({ action: 'forget', line: 'Squash merges.' })).toBe('Removed from memory: Squash merges.');
    expect(memory({ action: 'edit', line: null })).toBe('Rewrote its memory');
    expect(memory({ action: 'tidy', saved: 2, changed: 0, removed: 1 })).toBe('Tidied its memory: 2 saved, 1 removed');
    expect(memory({ action: 'tidy', saved: 0, changed: 0, removed: 0 })).toBe('Tidied its memory');
    expect(memory({ action: 'constructor' })).toBeNull();
  });

  it('says what changed in the instructions', () => {
    const instructions = (change: Record<string, unknown>) => words('agent_instructions', change);
    expect(instructions({ action: 'remember', line: 'Skip drafts.' })).toBe('Added to its instructions: Skip drafts.');
    expect(instructions({ action: 'forget', line: 'Skip drafts.' })).toBe(
      'Removed from its instructions: Skip drafts.',
    );
    expect(instructions({ action: 'edit', line: null })).toBe('Rewrote its instructions');
  });

  it('still says what a change was once it was taken back', () => {
    const { message_metadata } = changed('agent_instructions', { action: 'remember', line: 'Skip drafts.' });
    expect(agentLineOf({ message_metadata: asUndone(message_metadata, 'instructions') })).toEqual({
      document: 'instructions',
      agentProfileId: 'scout',
      revision: 4,
      words: 'Added to its instructions: Skip drafts.',
      undone: true,
    });
  });

  it('is nothing for a message someone wrote', () => {
    expect(agentLineOf({ message_metadata: null })).toBeNull();
    expect(agentLineOf({ message_metadata: { queue: { status: 'consumed' } } })).toBeNull();
    expect(agentLineOf({ message_metadata: { agent_memory: 'Squash merges.' } })).toBeNull();
  });
});

describe('agentReportOf', () => {
  it('names the run a message reports on', () => {
    const report = { session_id: 'run', title: 'Weekday PR check', automation_id: null };
    expect(agentReportOf({ message_metadata: { agent_report: report } })).toEqual({
      sessionId: 'run',
      title: 'Weekday PR check',
    });
    expect(agentReportOf({ message_metadata: { agent_report: { ...report, title: null } } })?.title).toBe(
      'Scheduled run',
    );
    expect(agentReportOf({ message_metadata: null })).toBeNull();
  });
});
