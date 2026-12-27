'use client';

import useSWR, { mutate } from 'swr';
import { getBackendAPI, type LimitsResponse } from '@/lib/backend-api';

const PLAN_LIMITS_KEY = 'plan-limits';

const readLimits = () => getBackendAPI(true).getLimits();

export function usePlanLimits(enabled = true): LimitsResponse | undefined {
  return useSWR<LimitsResponse>(enabled ? PLAN_LIMITS_KEY : null, readLimits).data;
}

/** Fetches by itself: SWR's `mutate(key)` alone does nothing while no component reads the key. */
export async function refreshPlanLimits(): Promise<LimitsResponse> {
  const limits = await readLimits();
  await mutate(PLAN_LIMITS_KEY, limits, { revalidate: false });
  return limits;
}
