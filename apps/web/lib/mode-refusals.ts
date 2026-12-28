import type { MessageResponse } from '@/lib/backend-api';
import { CONTROL_COMMAND_JSON_REGEX, isControlEnvelope, parseControlCommand } from '@/lib/control-messages';
import { isFromUser } from '@/lib/run-with';

const RUNNER_REFUSALS = [
  /^(?:Failed to (?:change|set)|Cannot change) (?:(?:permission|agent) )?mode\b/i,
  /^Invalid (?:(?:permission|OpenCode) )?mode\b/i,
  /^Mode switching is not supported\b/i,
  /^[^\n]{1,60} does not support permission mode \S+$/i,
  /^[^\n]{1,60} sets its approval mode at launch\./i,
  /^[^\n]{1,80} isn't available in this Codex$/i,
];

const RUNNER_CONFIRMATIONS = /^(?:(?:Permission mode|Mode|Agent) changed to|(?:Agent )?mode is already) /i;

export function saysModeRefused(content: string): boolean {
  const text = content.trim();
  return RUNNER_REFUSALS.some((pattern) => pattern.test(text));
}

function asksForMode(content: string): boolean {
  if (!isControlEnvelope(content)) return false;
  return (content.match(CONTROL_COMMAND_JSON_REGEX) ?? []).some((token) => {
    const setting = parseControlCommand(token)?.setting;
    return setting === 'permission_mode' || setting === 'agent_type';
  });
}

/** Message ids. The runners answer mode requests one at a time, in order. */
export function refusedModeChanges(messages: readonly MessageResponse[]): ReadonlySet<string> {
  const refused = new Set<string>();
  const unanswered: string[] = [];
  for (const { id, content, sender_type } of messages) {
    if (isFromUser({ sender_type })) {
      if (asksForMode(content)) unanswered.push(id);
    } else if (unanswered.length > 0) {
      const isRefusal = saysModeRefused(content);
      if (!isRefusal && !RUNNER_CONFIRMATIONS.test(content.trim())) continue;
      const asked = unanswered.shift();
      if (isRefusal && asked) refused.add(asked);
    }
  }
  return refused;
}
