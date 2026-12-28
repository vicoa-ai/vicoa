'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, ExternalLink, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DrawnCheck } from '@/components/ui/drawn-check';
import { Input } from '@/components/ui/input';
import { SmoothHeight } from '@/components/ui/smooth-height';
import { ContentSwap } from '@/components/ui/swap';
import type { AgentSignIn } from '@/lib/agent-sign-in';
import type { MachineSummary } from '@/lib/backend-api';
import { CODE_FONT } from '@/lib/code-font';
import { copyText } from '@/lib/copy-text';
import { useAgentSignIn } from '@/lib/hooks/use-agent-sign-in';
import { machineDisplayName } from '@/lib/machine-display';
import { openExternalUrl } from '@/lib/open-external';
import { toast } from '@/lib/toast';
import { useLocalMachineId } from '@/lib/use-is-local-machine';

export type SignInStep = 'starting' | 'in-browser' | 'bring-code' | 'type-code' | 'failed' | 'done';

export function signInStep(signIn: AgentSignIn | null, pageReportsBack: boolean): SignInStep {
  if (!signIn || signIn.phase === 'starting') return 'starting';
  if (signIn.phase !== 'waiting') return signIn.phase;
  if (signIn.userCode) return 'type-code';
  return signIn.takesCode && !pageReportsBack ? 'bring-code' : 'in-browser';
}

export function AgentSignInDialog({
  agentId,
  agentLabel,
  machine,
  onSignedIn,
  onResendMessage,
  onClose,
}: {
  agentId: string;
  agentLabel: string;
  machine: MachineSummary;
  onSignedIn: () => void;
  onResendMessage?: () => void;
  onClose: () => void;
}) {
  const localMachine = useLocalMachineId();
  const atMachine = localMachine.id === machine.machine_id;
  const { signIn, failure, submitCode, startAgain } = useAgentSignIn(
    machine.machine_id,
    agentId,
    localMachine.resolved ? atMachine : null,
  );

  // Claude's own link, unlike the page it opens by itself, ends on a code.
  const [openedByHand, setOpenedByHand] = useState(false);
  const step = failure ? 'failed' : signInStep(signIn, atMachine && !openedByHand);
  const machineName = machineDisplayName(machine);

  const url = signIn?.url;
  const opensHere = atMachine && step === 'in-browser' && signIn?.opensPage === false;
  useEffect(() => {
    if (opensHere && url) openExternalUrl(url);
  }, [opensHere, url]);

  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  });
  useEffect(() => {
    if (step === 'done') signedIn.current();
  }, [step]);

  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  const codeField = useRef<HTMLInputElement>(null);
  const sendCode = async () => {
    if (!code.trim() || sending) return;
    setSending(true);
    const refused = await submitCode(code);
    setSending(false);
    if (refused) toast.error("Couldn't sign in", { description: refused });
  };

  const openPage = () => {
    if (!url) return;
    openExternalUrl(url);
    setOpenedByHand(true);
    codeField.current?.focus();
  };
  const tryAgain = () => {
    setCode('');
    setOpenedByHand(false);
    startAgain();
  };

  const output = signIn?.output !== signIn?.error ? signIn?.output : undefined;
  const bodies: Record<SignInStep, ReactNode> = {
    starting: output ? (
      <>
        <Waiting>{agentLabel} hasn&apos;t given a sign-in link yet.</Waiting>
        <Output>{output}</Output>
      </>
    ) : (
      <Waiting>Getting the sign-in page</Waiting>
    ),
    'in-browser': (
      <>
        <Waiting>Finish signing in in your browser.</Waiting>
        <OpenPage onClick={openPage}>Open the page again</OpenPage>
      </>
    ),
    'bring-code': (
      <form
        id="agent-sign-in-code"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void sendCode();
        }}
      >
        <p className="text-muted-foreground">Sign in on the page, then paste the code it gives you.</p>
        <OpenPage onClick={openPage}>Open sign-in page</OpenPage>
        <Input
          ref={codeField}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Code"
          aria-label="Code from the sign-in page"
          disabled={sending}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="md:text-[13px]"
        />
      </form>
    ),
    'type-code': (
      <>
        <p className="text-muted-foreground">Sign in on the page and enter this code there.</p>
        <div className="flex items-center gap-2">
          <code className={`${CODE_FONT} select-all rounded-md bg-foreground/[0.07] px-3 py-1.5 text-base text-foreground`}>
            {signIn?.userCode}
          </code>
          <Button
            variant="ghost"
            size="sm"
            className="cursor-pointer text-muted-foreground"
            onClick={() => void copyText(signIn?.userCode ?? '', 'code')}
          >
            <Copy className="size-3.5" />
            Copy
          </Button>
        </div>
        <OpenPage onClick={openPage}>Open sign-in page</OpenPage>
      </>
    ),
    failed: (
      <>
        <p className="break-words text-danger">{failure ?? signIn?.error ?? `${agentLabel} didn't say why.`}</p>
        {output && <Output>{output}</Output>}
      </>
    ),
    done: (
      <p className="flex items-center gap-2 text-foreground">
        <DrawnCheck className="text-green-500" />
        Signed in
      </p>
    ),
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] font-mono sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Sign in to {agentLabel}</DialogTitle>
          <DialogDescription>On {machineName}</DialogDescription>
        </DialogHeader>
        <SmoothHeight of={`${step}:${output ?? ''}`}>
          <ContentSwap value={step} className="space-y-3 py-1 text-[13px]">
            {bodies[step]}
          </ContentSwap>
        </SmoothHeight>
        <DialogFooter>
          {step === 'done' && !onResendMessage ? (
            <Button data-dialog-confirm className="cursor-pointer" onClick={onClose}>
              Done
            </Button>
          ) : (
            <Button variant="outline" className="cursor-pointer" onClick={onClose}>
              {step === 'done' || step === 'failed' ? 'Close' : 'Cancel'}
            </Button>
          )}
          {step === 'done' && onResendMessage && (
            <Button
              data-dialog-confirm
              className="cursor-pointer"
              onClick={() => {
                onClose();
                onResendMessage();
              }}
            >
              Retry
            </Button>
          )}
          {step === 'failed' && (
            <Button data-dialog-confirm className="cursor-pointer" onClick={tryAgain}>
              Try again
            </Button>
          )}
          {step === 'bring-code' && (
            <Button type="submit" form="agent-sign-in-code" className="cursor-pointer" disabled={!code.trim() || sending}>
              {sending && <Loader2 className="size-3.5 animate-spin" />}
              Sign in
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-muted-foreground">
      <Loader2 className="size-3.5 shrink-0 animate-spin" />
      <span>{children}</span>
    </p>
  );
}

function OpenPage({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button type="button" variant="soft" className="cursor-pointer rounded-lg text-[13px]" onClick={onClick}>
      {children}
      <ExternalLink className="size-3.5" />
    </Button>
  );
}

function Output({ children }: { children: string }) {
  return (
    <div
      className={`${CODE_FONT} custom-scrollbar max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-foreground/[0.05] px-3 py-2 text-[11px] text-muted-foreground`}
    >
      {children}
    </div>
  );
}
