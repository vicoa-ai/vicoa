import { useCallback, useEffect, useMemo, useRef } from 'react';
import useSWR from 'swr';

import { isCompleted } from '@/app/dashboard/automation/lib/state';
import {
  getBackendAPI,
  refusalReason,
  type AgentProfile,
  type AutomationResponse,
} from '@/lib/backend-api';
import { toast } from '@/lib/toast';

const SETTLE_MS = 1500;
const NO_AUTOMATIONS: AutomationResponse[] = [];

/** What runs an agent on a schedule, the automations it set up in its chat among
 *  them. `messageCount` grows with that chat, where it may set up another. */
export function useAgentSchedule(
  { id, chat_session_id }: AgentProfile,
  messageCount = 0,
): {
  schedule: AutomationResponse[];
  loaded: boolean;
  setEnabled: (automation: AutomationResponse, enabled: boolean) => Promise<void>;
} {
  const { data, mutate } = useSWR('agent-schedule', () => getBackendAPI(true).listAutomations(), {
    shouldRetryOnError: false,
  });
  const seen = useRef(messageCount);
  useEffect(() => {
    if (seen.current === messageCount) return;
    seen.current = messageCount;
    const timer = setTimeout(() => void mutate(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [messageCount, mutate]);

  const show = useCallback(
    (changed: AutomationResponse) =>
      mutate((list) => list?.map((automation) => (automation.id === changed.id ? changed : automation)), {
        revalidate: false,
      }),
    [mutate],
  );
  const setEnabled = useCallback(
    async (automation: AutomationResponse, enabled: boolean) => {
      void show({ ...automation, enabled });
      try {
        await show(await getBackendAPI(true).updateAutomation(automation.id, { enabled }));
      } catch (err) {
        console.error('Failed to turn an automation on or off:', err);
        void show(automation);
        toast.error(`Couldn't turn “${automation.title}” ${enabled ? 'on' : 'off'}`, {
          description: refusalReason(err),
        });
      }
    },
    [show],
  );

  const schedule = useMemo(
    () =>
      (data ?? NO_AUTOMATIONS).filter(
        (automation) =>
          !isCompleted(automation) &&
          (automation.agent_profile_id === id ||
            (!!chat_session_id && automation.agent_instance_id === chat_session_id)),
      ),
    [data, id, chat_session_id],
  );
  return { schedule, loaded: data !== undefined, setEnabled };
}
