'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

import { AgentSignInDialog } from '@/components/dashboard/agent-sign-in-dialog';
import { Button } from '@/components/ui/button';
import { TextSwap } from '@/components/ui/swap';
import { agentLabel } from '@/lib/agent-catalog';
import { canSignInFromApp, findSignInPrompt } from '@/lib/agent-sign-in';
import type { MachineSummary, MessageResponse } from '@/lib/backend-api';
import { isMachineOnline } from '@/lib/session-liveness';

interface SignInAction {
  messageId: string;
  label: 'Sign in' | 'Retry';
  busy: boolean;
  onClick: () => void;
}

/** Null outside `ChatSignIn` (a shared chat, a preview), so no button shows there. */
const SignInActionContext = createContext<SignInAction | null>(null);

/**
 * Gives the `SignInButton` under a signed-out message its action: sign in, then
 * send the unanswered message again.
 */
export function ChatSignIn({
  messages,
  machine,
  onRetry,
  children,
}: {
  messages: readonly MessageResponse[];
  /** Undefined when signing in there isn't the viewer's to do. */
  machine: MachineSummary | undefined;
  onRetry: (message: MessageResponse) => Promise<void>;
  children: ReactNode;
}) {
  const prompt = useMemo(() => findSignInPrompt(messages), [messages]);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [signedInFor, setSignedInFor] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const available = prompt && machine && canSignInFromApp(machine, prompt.agent) && isMachineOnline(machine);
  const messageId = available ? prompt.messageId : null;
  const unanswered = prompt?.unanswered ?? null;
  const signedIn = messageId !== null && signedInFor === messageId;

  const retry = async (message: MessageResponse) => {
    setRetrying(true);
    await onRetry(message);
    setRetrying(false);
  };

  const action: SignInAction | null =
    messageId === null || (signedIn && !unanswered)
      ? null
      : {
          messageId,
          label: signedIn ? 'Retry' : 'Sign in',
          busy: retrying,
          onClick: () => {
            if (signedIn && unanswered) void retry(unanswered);
            else setOpenFor(messageId);
          },
        };

  return (
    <SignInActionContext.Provider value={action}>
      {children}
      {prompt && machine && openFor === prompt.messageId && (
        <AgentSignInDialog
          agentId={prompt.agent}
          agentLabel={agentLabel(prompt.agent)}
          machine={machine}
          onSignedIn={() => setSignedInFor(prompt.messageId)}
          onResendMessage={unanswered ? () => void retry(unanswered) : undefined}
          onClose={() => setOpenFor(null)}
        />
      )}
    </SignInActionContext.Provider>
  );
}

export function SignInButton({ messageId }: { messageId: string }) {
  const action = useContext(SignInActionContext);
  if (action?.messageId !== messageId) return null;
  return (
    <div className="px-4">
      <Button
        variant="soft"
        size="sm"
        className="cursor-pointer rounded-lg text-[13px]"
        disabled={action.busy}
        onClick={action.onClick}
      >
        {action.busy && <Loader2 className="size-3.5 animate-spin" />}
        <TextSwap>{action.label}</TextSwap>
      </Button>
    </div>
  );
}
