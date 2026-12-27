'use client';

import { useState, type ReactNode } from 'react';
import useSWR from 'swr';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { SmoothHeight } from '@/components/ui/smooth-height';
import { StepTransition, useStepSlide } from '@/components/ui/step-transition';
import { getBackendAPI, refusalReason, type MachineSummary } from '@/lib/backend-api';
import { trackMachineLimitMachineRemoved, type MachineLimitSurface } from '@/lib/desktop-telemetry';
import { lastSeenLabel, machineDisplayName } from '@/lib/machine-display';
import {
  announceMachineRoom,
  byLeastRecentlySeen,
  machineAllowance,
  machineLimitReason,
} from '@/lib/machine-limit';
import { refreshPlanLimits, usePlanLimits } from '@/lib/plan-limits';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

const OFFER = 0;
const REPLACE = 1;

export interface MachineLimitHeading {
  title: string;
  body: string;
}

/**
 * The plan has no room for this computer: get Pro, or replace a machine. The
 * surface showing it must run `useMachineLimitRecovery`, which connects this
 * computer once there is room.
 */
export function MachineLimitPrompt({
  surface,
  detail,
  onGetPro,
  heading,
  later,
}: {
  surface: MachineLimitSurface;
  detail: string;
  onGetPro: () => void;
  heading: (heading: MachineLimitHeading) => ReactNode;
  /** A way past the prompt, where the surface has no other. */
  later?: ReactNode;
}) {
  const [step, setStep] = useState(OFFER);
  const slide = useStepSlide(step);
  const limits = usePlanLimits();
  const { data: machines, mutate } = useSWR('machines-in-use', () =>
    getBackendAPI(true).listMachines(),
  );

  return (
    <SmoothHeight of={String(slide.shown)}>
      <StepTransition slide={slide} className="grid gap-5">
        {slide.shown === OFFER ? (
          <>
            {heading({
              title: "You've reached your machine limit",
              body: `${machineLimitReason(limits, detail)} With Vicoa Pro, connect this computer and as many others as you like.`,
            })}
            <Actions later={later}>
              <Button
                variant="outline"
                disabled={!machines?.length}
                onClick={() => setStep(REPLACE)}
              >
                Replace a machine
              </Button>
              <Button onClick={onGetPro}>Get Vicoa Pro</Button>
            </Actions>
          </>
        ) : (
          <>
            {heading({
              title: 'Replace a machine',
              body: "Pick the one to disconnect. Its sessions stay in your history, but you can't run agents there and its automations are paused.",
            })}
            <ReplaceMachine
              surface={surface}
              machines={machines ?? []}
              reload={() => void mutate()}
              onBack={() => setStep(OFFER)}
              later={later}
            />
          </>
        )}
      </StepTransition>
    </SmoothHeight>
  );
}

function Actions({ later, children }: { later?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      {later}
      <div className={cn('grid grid-cols-2 gap-2', later ? 'ml-auto' : 'w-full')}>{children}</div>
    </div>
  );
}

function ReplaceMachine({
  surface,
  machines,
  reload,
  onBack,
  later,
}: {
  surface: MachineLimitSurface;
  machines: MachineSummary[];
  reload: () => void;
  onBack: () => void;
  later?: ReactNode;
}) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const now = Date.now();
  const rows = byLeastRecentlySeen(machines, now);
  const picked = rows.find((machine) => machine.machine_id === pickedId) ?? rows[0];

  const replace = async () => {
    if (!picked || replacing) return;
    setReplacing(true);
    try {
      await getBackendAPI(true).deleteMachine(picked.machine_id);
    } catch (error) {
      toast.error("Couldn't replace machine", { description: refusalReason(error) });
      setReplacing(false);
      return;
    }
    trackMachineLimitMachineRemoved(surface);
    announceMachineRoom();
    const allowance = await refreshPlanLimits().then(machineAllowance, () => null);
    // `replacing` stays on: this computer is connecting, and the prompt closes once it has.
    if (!allowance?.full) return;
    // An account from before the cap can hold more machines than the plan includes.
    reload();
    setReplacing(false);
    toast.success(`Removed “${machineDisplayName(picked)}”`, {
      description: `You still have ${allowance.used} machines, so pick another one to replace.`,
    });
  };

  return (
    <>
      <RadioGroup
        aria-label="Machine to replace"
        value={picked?.machine_id ?? ''}
        onValueChange={setPickedId}
        disabled={replacing}
        className="custom-scrollbar max-h-52 gap-0 divide-y divide-border/50 overflow-y-auto rounded-xl border border-border/60 bg-foreground/[0.03]"
      >
        {rows.map((machine) => (
          <label
            key={machine.machine_id}
            className="flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors hover:bg-foreground/[0.03]"
          >
            <RadioGroupItem
              value={machine.machine_id}
              className="cursor-pointer border-muted-foreground/60 data-[state=checked]:border-primary"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-foreground">
                {machineDisplayName(machine)}
              </span>
              <span className="block text-xs text-muted-foreground">
                {lastSeenLabel(machine, now)}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>
      <Actions later={later}>
        <Button variant="outline" disabled={replacing} onClick={onBack}>
          Back
        </Button>
        <Button data-dialog-confirm disabled={!picked || replacing} onClick={() => void replace()}>
          {replacing ? 'Replacing…' : 'Replace'}
        </Button>
      </Actions>
    </>
  );
}
