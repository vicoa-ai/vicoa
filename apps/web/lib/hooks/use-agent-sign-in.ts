'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  isSigningIn,
  rpcAgentSignInStatus,
  rpcCancelAgentSignIn,
  rpcStartAgentSignIn,
  rpcSubmitAgentSignInCode,
  type AgentSignIn,
} from '@/lib/agent-sign-in';
import { machineFailureReason } from '@/lib/desktop-provider-config';

const POLL_MS = 1_500;
const MISSED_POLLS = 8;

/**
 * Signs in for as long as the caller is mounted. `browser` is null until it is
 * known whether the user is at that machine.
 */
export function useAgentSignIn(machineId: string, agent: string, browser: boolean | null) {
  const [signIn, setSignIn] = useState<AgentSignIn | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const show = useRef<(next: AgentSignIn) => void>(() => undefined);

  useEffect(() => {
    if (browser === null) return;
    let closed = false;
    let ended = false;
    let missed = 0;
    let id: string | null = null;
    let timer = 0;

    const later = (run: () => void, ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, ms);
    };
    const fail = (err: unknown) => {
      if (!closed) setFailure(machineFailureReason(err));
    };
    const land = (next: AgentSignIn) => {
      // An answer that was on its way while the sign-in ended is out of date.
      if (closed || ended) return;
      id = next.id;
      missed = 0;
      ended = !isSigningIn(next);
      setSignIn(next);
      if (!ended) later(() => poll(next.id), POLL_MS);
    };
    const poll = (signInId: string) => {
      rpcAgentSignInStatus(machineId, signInId).then(land, (err: unknown) => {
        if (closed || ended) return;
        missed += 1;
        if (missed < MISSED_POLLS) later(() => poll(signInId), POLL_MS);
        else fail(err);
      });
    };
    const cancel = (signInId: string) => {
      rpcCancelAgentSignIn(machineId, signInId).catch(() => {
        // The machine gives up on it by itself after a while.
      });
    };

    setSignIn(null);
    setFailure(null);
    show.current = land;
    later(() => {
      rpcStartAgentSignIn(machineId, agent, browser).then((next) => (closed ? cancel(next.id) : land(next)), fail);
    }, 0);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      if (id && !ended) cancel(id);
    };
  }, [agent, attempt, browser, machineId]);

  /** Resolves to why the code didn't go through, or null. */
  const submitCode = useCallback(
    async (code: string): Promise<string | null> => {
      if (!signIn) return null;
      try {
        const next = await rpcSubmitAgentSignInCode(machineId, signIn.id, code);
        show.current(next);
        return next.refused ?? null;
      } catch (err) {
        return machineFailureReason(err);
      }
    },
    [machineId, signIn],
  );
  const startAgain = useCallback(() => setAttempt((n) => n + 1), []);

  return { signIn, failure, submitCode, startAgain };
}
