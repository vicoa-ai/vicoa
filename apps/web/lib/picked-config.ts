import type { SessionConfig } from '@/lib/agent-catalog';
import { storedSessionConfig } from '@/lib/session-resume';

function storageKey(draftKey: string): string {
  return `picked-config-${draftKey}`;
}

/** What was picked for a session that hasn't started, kept as long as its draft
 *  in this tab. */
export function loadPickedConfig(draftKey: string): SessionConfig | null {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(storageKey(draftKey)) ?? 'null');
    if (typeof stored !== 'object' || stored === null) return null;
    const fields: Record<string, unknown> = { ...stored };
    return typeof fields.agent === 'string' ? storedSessionConfig(fields.agent, fields) : null;
  } catch {
    // Unreadable or blocked storage: nothing was picked.
    return null;
  }
}

export function savePickedConfig(draftKey: string, config: SessionConfig | null): void {
  try {
    if (config) sessionStorage.setItem(storageKey(draftKey), JSON.stringify(config));
    else sessionStorage.removeItem(storageKey(draftKey));
  } catch (err) {
    console.error('Failed to save the picked settings:', err);
  }
}
