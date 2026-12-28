import { describe, expect, it } from 'vitest';
import { agentLineOf, agentReportOf, asUndone } from './agent-chat-messages';

const memory = (change: Record<string, unknown>) => ({
  message_metadata: { agent_memory: { agent_profile_id: 'scout', revision: 4, ...change } },
});

describe('agentLineOf', () => {
  it('says what changed in the memory', () => {
    const words = (change: Record<string, unknown>) => {
      const line = agentLineOf(memory(change));
      return line?.kind === 'memory' ? line.words : null;
    };
    expect(words({ action: 'remember', line: 'Squash merges.' })).toBe('Remembered: Squash merges.');
    expect(words({ action: 'forget', line: 'Squash merges.' })).toBe('Forgot: Squash merges.');
    expect(words({ action: 'edit', line: null })).toBe('Rewrote its memory');
    expect(words({ action: 'constructor' })).toBeNull();
  });

  it('says what became of a change that was taken back', () => {
    const { message_metadata } = memory({ action: 'remember', line: 'Squash merges.' });
    expect(agentLineOf({ message_metadata: asUndone(message_metadata) })).toEqual({
      kind: 'memory',
      agentProfileId: 'scout',
      revision: 4,
      words: 'Removed from memory',
      undone: true,
    });
  });

  it('lists what a fresh start kept, and leaves out what there was none of', () => {
    const kept = (started_fresh: Record<string, unknown>) => {
      const line = agentLineOf({ message_metadata: { started_fresh } });
      return line?.kind === 'fresh' ? line.kept : null;
    };
    expect(
      kept({
        memory_lines: 9,
        messages: 3,
        sessions: [
          { id: 'a', title: 'Merge #128?', waiting: true },
          { id: 'b', title: 'Fix the test', waiting: false },
          { id: 'c', title: null, waiting: false },
        ],
      }),
    ).toEqual([
      'Memory, 9 lines',
      'The last 3 messages',
      'Waiting on you: Merge #128?',
      'Open sessions: Fix the test, Untitled',
    ]);
    expect(kept({ memory_lines: 1, messages: 1, sessions: [] })).toEqual(['Memory, 1 line', 'The last message']);
    expect(kept({ memory_lines: 0, messages: 0, sessions: [] })).toEqual([]);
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
