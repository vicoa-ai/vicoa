// Stale-while-revalidate cache for the Automations page: the module-level copy
// survives route changes, the one on disk (lib/client-cache.ts) a reload.

import type { AutomationResponse, MachineSummary } from '@/lib/backend-api';
import type { AgentCatalog } from '@/lib/agent-catalog';
import { cachedList, clientCache } from '@/lib/client-cache';

export interface AutomationCacheData {
  automations: AutomationResponse[];
  machines: MachineSummary[];
  catalog: AgentCatalog;
}

const stored = cachedList<AutomationCacheData>('automations');

let cache: AutomationCacheData | null = null;
clientCache.onClear(() => {
  cache = null;
});

export function getAutomationCache(): AutomationCacheData | null {
  return cache;
}

export function readStoredAutomations(): Promise<AutomationCacheData | null> {
  return stored.read();
}

export function setAutomationCache(data: AutomationCacheData): void {
  cache = data;
  stored.save(data);
}
