'use client';

/**
 * Settings → Providers: the coding agents one machine can run.
 *
 * `?tab=providers` lists one machine's providers, `&agent=<id>` opens one of
 * them, `&machine=<id>` picks the machine. In the URL so a view survives a
 * reload and back/forward.
 *
 * The daemon looks for each CLI only when asked, so the page asks when it opens
 * and whenever the user comes back to it.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { ArrowLeft, ChevronRight, ExternalLink, Loader2, Plus, RefreshCw } from 'lucide-react';

import { AddProviderDialog } from '@/components/dashboard/add-provider-dialog';
import { AgentSignInDialog } from '@/components/dashboard/agent-sign-in-dialog';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { providerSetupHref } from '@/lib/agent-availability';
import { canSignInFromApp } from '@/lib/agent-sign-in';
import { AGENT_CATALOG_FALLBACK, type AcpCatalogEntry, type CachedAgentEntry } from '@/lib/agent-catalog';
import { getBackendAPI, type MachineSummary } from '@/lib/backend-api';
import { CODE_FONT } from '@/lib/code-font';
import { machineSupportsAgentScan, rpcScanAgents } from '@/lib/desktop-agent-scan';
import {
  canProbeProvider,
  failedCheckStage,
  machineFailureReason,
  machineSupportsAgentStatus,
  machineSupportsProviderConfig,
  rpcAgentStatus,
  rpcAgentUpdate,
  rpcProviderAdd,
  rpcProviderProbe,
  rpcProviderRemove,
  rpcStartProviderCheck,
  type AgentStatus,
  type ProviderCheck,
} from '@/lib/desktop-provider-config';
import { lastSeenLabel, machineDisplayName } from '@/lib/machine-display';
import { openExternalUrl } from '@/lib/open-external';
import {
  failedCheckLabel,
  installTarget,
  isAgentStatusBusy,
  machineProviders,
  pickMachine,
  providerSummary,
  providersSettingsHref,
  setupGuideUrl,
  SIGN_IN_NEEDED,
  withMachineAgents,
  type MachineProvider,
} from '@/lib/provider-settings';
import { isMachineOnline } from '@/lib/session-liveness';
import { toast } from '@/lib/toast';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { MACHINES_KEY } from '@/lib/use-machines';
import { cn } from '@/lib/utils';

/** Heartbeats age: without a refetch an open page would show every machine offline. */
const MACHINES_REFRESH_MS = 30_000;
const STATUS_POLL_MS = 2_000;
const SCAN_AGAIN_MS = 10_000;
const INSTALL_WAIT_MS = 10 * 60_000;

function SectionCard({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-foreground/[0.03]">
      {children}
    </div>
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return <h2 className="mb-3 text-sm text-foreground/90">{children}</h2>;
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <SectionCard>
      <div className="flex items-center gap-2.5 px-4 py-5 text-sm text-muted-foreground">{children}</div>
    </SectionCard>
  );
}

/** The right edge holds one value or one button, never both: an action gets its own row. */
function Row({
  label,
  problem,
  hint,
  output,
  children,
}: {
  label: string;
  problem?: boolean;
  hint?: ReactNode;
  output?: string;
  children?: ReactNode;
}) {
  return (
    <div className="px-4 py-2.5">
      <div className="flex min-h-9 items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className={cn('text-[13px]', problem ? 'text-danger' : 'text-foreground')}>{label}</div>
          {hint && <div className="mt-0.5 break-words text-xs text-muted-foreground">{hint}</div>}
        </div>
        <div className="shrink-0 text-[13px] text-muted-foreground">{children}</div>
      </div>
      {output && (
        <div
          className={cn(
            CODE_FONT,
            'custom-scrollbar mb-0.5 mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap text-[11px] text-muted-foreground/80',
          )}
        >
          {output}
        </div>
      )}
    </div>
  );
}

export function ProvidersSettingsSection() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const providerId = searchParams.get('agent');
  const askedMachineId = searchParams.get('machine');

  // Not `useMachines`: it fetches nothing in the logged-out desktop app, where
  // the local daemon answers this for itself.
  const {
    data: machines,
    error: machinesError,
    mutate: mutateMachines,
  } = useSWR<MachineSummary[]>(MACHINES_KEY, () => getBackendAPI(true).listMachines(), {
    refreshInterval: MACHINES_REFRESH_MS,
  });
  const { data: servedCatalog } = useSWR('agent-catalog', () => getBackendAPI(true).getAgentCatalog(), {
    revalidateOnFocus: false,
  });
  const catalog = servedCatalog?.agents?.length ? servedCatalog : AGENT_CATALOG_FALLBACK;

  // Settled once, so the page doesn't hop between machines as they come and go.
  const localMachine = useLocalMachineId();
  const [defaultMachineId, setDefaultMachineId] = useState<string | null>(null);
  useEffect(() => {
    if (defaultMachineId || !machines || !localMachine.resolved) return;
    setDefaultMachineId(pickMachine(machines, [localMachine.id])?.machine_id ?? null);
  }, [defaultMachineId, localMachine.id, localMachine.resolved, machines]);
  const machine =
    machines && (askedMachineId || localMachine.resolved)
      ? pickMachine(machines, [askedMachineId, defaultMachineId, localMachine.id])
      : null;
  const machineId = machine?.machine_id ?? null;

  const { data: modelCache, mutate: mutateModels } = useSWR(
    machineId ? ['machine-agent-models', machineId] : null,
    () => getBackendAPI(true).getMachineAgentModels(machineId ?? ''),
  );

  const online = !!machine && isMachineOnline(machine);
  const canScan = online && machineSupportsAgentScan(machine);
  const canConfigure = online && machineSupportsProviderConfig(machine);
  const canStatus = online && machineSupportsAgentStatus(machine);
  const providers = machine && machineProviders(catalog, machine, modelCache?.models ?? {});

  const installedIds = providers?.filter((p) => p.installed).map((p) => p.id) ?? [];
  const { data: statuses, mutate: mutateStatuses } = useSWR(
    canStatus && machineId ? ['agent-status', machineId, installedIds.join()] : null,
    () => rpcAgentStatus(machineId ?? '', installedIds),
    { refreshInterval: (latest) => (isAgentStatusBusy(latest) ? STATUS_POLL_MS : 0), keepPreviousData: true },
  );
  // A check or an update that ends can leave the machine with a new model list.
  const busy = isAgentStatusBusy(statuses);
  useEffect(() => {
    if (!busy) void mutateModels();
  }, [busy, mutateModels]);

  const applyAgents = useCallback(
    (id: string, available: Record<string, boolean> | undefined, labels?: Record<string, string | null>) =>
      mutateMachines((list) => list && withMachineAgents(list, id, available, labels), { revalidate: false }),
    [mutateMachines],
  );

  const scannedAt = useRef(0);
  const scanAgents = useCallback(async () => {
    if (!canScan || !machineId) return;
    scannedAt.current = Date.now();
    await applyAgents(machineId, await rpcScanAgents(machineId));
  }, [applyAgents, canScan, machineId]);

  useEffect(() => {
    const scanQuietly = () => {
      if (document.visibilityState !== 'visible' || Date.now() - scannedAt.current < SCAN_AGAIN_MS) return;
      scanAgents().catch(() => {
        // Nobody asked for this scan; the list keeps what the machine last reported.
      });
    };
    scannedAt.current = 0;
    scanQuietly();
    window.addEventListener('focus', scanQuietly);
    document.addEventListener('visibilitychange', scanQuietly);
    return () => {
      window.removeEventListener('focus', scanQuietly);
      document.removeEventListener('visibilitychange', scanQuietly);
    };
  }, [scanAgents]);

  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);

  if (!machine) {
    return (
      <section>
        <ListHeader />
        <div className="mt-8">
          {machines && machines.length === 0 ? (
            <SectionCard>
              <Row
                label="No machines connected"
                hint="Vicoa finds agents on computers running the desktop app or the Vicoa CLI."
              >
                <SoftButton onClick={() => router.push('/dashboard/settings?tab=machines')}>Add a machine</SoftButton>
              </Row>
            </SectionCard>
          ) : machinesError && !machines ? (
            <Notice>Couldn&apos;t load your machines. Check your connection.</Notice>
          ) : (
            <Notice>
              <Loader2 className="h-4 w-4 animate-spin" />
              Looking for your agents…
            </Notice>
          )}
        </div>
      </section>
    );
  }

  const refresh = async () => {
    setRefreshing(true);
    try {
      await scanAgents();
      void mutateStatuses();
      void mutateModels();
    } catch (err) {
      toast.error(`Couldn't refresh ${machineDisplayName(machine)}`, { description: machineFailureReason(err) });
    } finally {
      setRefreshing(false);
    }
  };

  const add = async (entry: AcpCatalogEntry): Promise<boolean> => {
    try {
      const result = await rpcProviderAdd(machine.machine_id, entry);
      await applyAgents(machine.machine_id, result.available_agents, { [entry.id]: result.label ?? entry.label });
      return true;
    } catch (err) {
      toast.error(`Couldn't add ${entry.label}`, { description: machineFailureReason(err) });
      return false;
    }
  };

  const remove = async (provider: MachineProvider): Promise<boolean> => {
    try {
      const result = await rpcProviderRemove(machine.machine_id, provider.id);
      await applyAgents(machine.machine_id, result.available_agents, { [provider.id]: null });
      router.replace(providersSettingsHref(machine.machine_id), { scroll: false });
      return true;
    } catch (err) {
      toast.error(`Couldn't remove ${provider.label}`, { description: machineFailureReason(err) });
      return false;
    }
  };

  if (providerId) {
    return (
      <ProviderDetail
        key={`${machine.machine_id}:${providerId}`}
        machine={machine}
        online={online}
        listed={providers?.find((p) => p.id === providerId)}
        canConfigure={canConfigure}
        status={statuses?.[providerId]}
        onScanAgents={scanAgents}
        onStatus={canStatus ? () => mutateStatuses() : null}
        onModels={(models) =>
          void mutateModels(
            (cache) => ({ modes: cache?.modes ?? {}, models: { ...cache?.models, [providerId]: models } }),
            { revalidate: false },
          )
        }
        onRemove={remove}
      />
    );
  }

  return (
    <section>
      <ListHeader />
      <div className="mt-8">
        <div className="mb-3 flex min-h-7 items-center gap-2">
          <MachinePicker
            machines={machines ?? []}
            machine={machine}
            onPick={(id) => router.replace(providersSettingsHref(id), { scroll: false })}
          />
          {!online && (
            <span className="min-w-0 truncate text-xs text-muted-foreground/70">{lastSeenLabel(machine)}</span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {canScan && (
              <Button
                variant="ghost"
                size="sm"
                className="h-9 shrink-0 cursor-pointer rounded-lg px-3 text-[13px] text-muted-foreground"
                disabled={refreshing}
                onClick={() => void refresh()}
              >
                <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
                <span className="max-sm:sr-only">Refresh</span>
              </Button>
            )}
            {canConfigure && (
              <SoftButton onClick={() => setAdding(true)}>
                <Plus className="size-3.5" />
                Add provider
              </SoftButton>
            )}
          </div>
        </div>
        {providers ? (
          <SectionCard>
            {providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                status={statuses?.[provider.id]}
                machineId={machine.machine_id}
              />
            ))}
          </SectionCard>
        ) : (
          <Notice>This machine hasn&apos;t reported its agents. Update Vicoa on it to see them here.</Notice>
        )}
        {providers && online && !canConfigure && (
          <p className="mt-2 text-xs text-muted-foreground/70">Update Vicoa on this machine to add more providers.</p>
        )}
        {machinesError && (
          <p className="mt-2 text-xs text-warning">Couldn&apos;t reach the server, so this list may be out of date.</p>
        )}
      </div>
      {adding && canConfigure && (
        <AddProviderDialog
          catalog={catalog}
          machine={machine}
          onAdd={add}
          onAdded={(entry) => {
            setAdding(false);
            router.push(providerSetupHref(entry.id, machine.machine_id), { scroll: false });
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </section>
  );
}

function ListHeader() {
  return (
    <>
      <h1 className="text-2xl font-light tracking-tight text-foreground">Providers</h1>
      <p className="mt-2 text-sm text-muted-foreground">The coding agents Vicoa can run on your machines.</p>
    </>
  );
}

function OnlineDot({ online }: { online: boolean }) {
  return <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', online ? 'bg-green-500' : 'bg-border')} />;
}

function MachinePicker({
  machines,
  machine,
  onPick,
}: {
  machines: readonly MachineSummary[];
  machine: MachineSummary;
  onPick: (machineId: string) => void;
}) {
  const option = (m: MachineSummary) => (
    <span className="flex min-w-0 items-center gap-2">
      <OnlineDot online={isMachineOnline(m)} />
      <span className="truncate">{machineDisplayName(m)}</span>
    </span>
  );
  if (machines.length < 2) return <h2 className="min-w-0 text-sm text-foreground/90">{option(machine)}</h2>;
  return (
    <Select value={machine.machine_id} onValueChange={onPick}>
      <SelectTrigger
        aria-label="Machine"
        className="h-9 w-auto min-w-0 cursor-pointer gap-2 rounded-lg border-0 bg-foreground/[0.07] px-3.5 py-0 text-[13px] shadow-none hover:bg-foreground/[0.12] focus:ring-0 focus:ring-offset-0"
      >
        <SelectValue>{option(machine)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className="bg-menu font-mono">
        {machines.map((m) => (
          <SelectItem
            key={m.machine_id}
            value={m.machine_id}
            className="cursor-pointer text-xs focus:bg-foreground/[0.06] focus:text-foreground dark:focus:bg-foreground/10"
          >
            {option(m)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ProviderRow({
  provider,
  status,
  machineId,
}: {
  provider: MachineProvider;
  status: AgentStatus | undefined;
  machineId: string;
}) {
  const summary = providerSummary(provider, status);
  return (
    <Link
      href={providerSetupHref(provider.id, machineId)}
      scroll={false}
      className="flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-foreground/[0.04]"
    >
      <span className={cn('flex shrink-0', !provider.installed && 'opacity-50')}>
        <AgentTypeIcon agentTypeName={provider.id} size={18} whiteForOpenAI />
      </span>
      <div className="min-w-0 flex-1">
        <div className={cn('truncate text-[13px]', provider.installed ? 'text-foreground' : 'text-muted-foreground')}>
          {provider.label}
        </div>
        <div
          className={cn(
            'mt-0.5 truncate text-xs',
            summary.attention ? 'text-danger' : 'text-muted-foreground',
            !provider.installed && 'opacity-70',
          )}
        >
          {summary.text}
        </div>
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70" />
    </Link>
  );
}

function ProviderDetail({
  machine,
  online,
  listed,
  canConfigure,
  status,
  onScanAgents,
  onStatus,
  onModels,
  onRemove,
}: {
  machine: MachineSummary;
  online: boolean;
  listed: MachineProvider | undefined;
  canConfigure: boolean;
  status: AgentStatus | undefined;
  onScanAgents: () => Promise<void>;
  /** Read `status` again; null when the machine's daemon reports none. */
  onStatus: (() => Promise<unknown>) | null;
  onModels: (models: CachedAgentEntry[]) => void;
  onRemove: (provider: MachineProvider) => Promise<boolean>;
}) {
  // An older daemon answers a check directly and reports none afterwards.
  const [directCheck, setDirectCheck] = useState<ProviderCheck | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  // A removed provider leaves the list before the page does; keep drawing it.
  const [removing, setRemoving] = useState<MachineProvider | null>(null);
  const provider = listed ?? removing;
  const machineName = machineDisplayName(machine);
  const check = onStatus ? status?.check : (directCheck ?? undefined);
  const version = status?.version ?? check?.version;

  const runCheck = async (id: string) => {
    try {
      if (onStatus) {
        await rpcStartProviderCheck(machine.machine_id, id);
        await onStatus();
        return;
      }
      setDirectCheck({ running: true });
      const result = await rpcProviderProbe(machine.machine_id, id);
      setDirectCheck({ ...result, version: result.agent?.version });
      if (result.ok && result.models?.length) onModels(result.models);
    } catch (err) {
      setDirectCheck(null);
      toast.error(`Couldn't check ${provider?.label ?? id}`, { description: machineFailureReason(err) });
    }
  };

  const canCheck = !!provider?.installed && canConfigure && canProbeProvider(provider);
  const waitForInstall = useInstallWait(provider?.installed ?? false, onScanAgents, () => {
    if (canCheck && provider) void runCheck(provider.id);
  });

  const update = async (target: MachineProvider) => {
    try {
      await rpcAgentUpdate(machine.machine_id, target.id);
      await onStatus?.();
    } catch (err) {
      toast.error(`Couldn't update ${target.label}`, { description: machineFailureReason(err) });
    }
  };

  const backLink = (
    <Link
      href={providersSettingsHref(machine.machine_id)}
      scroll={false}
      className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      All providers
    </Link>
  );

  if (!provider) {
    return (
      <section>
        {backLink}
        <p className="mt-6 text-sm text-muted-foreground">{machineName} doesn&apos;t have this provider.</p>
      </section>
    );
  }

  return (
    <section>
      {backLink}
      <div className="mt-6 flex items-center gap-3">
        <AgentTypeIcon agentTypeName={provider.id} size={24} whiteForOpenAI />
        <h1 className="min-w-0 truncate text-2xl font-light tracking-tight text-foreground">{provider.label}</h1>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        On {machineName}
        {!online && `. ${lastSeenLabel(machine)}`}
      </p>

      <div className="mt-8">
        <SectionCard>
          <Row label="Status">
            <StatusValue provider={provider} online={online} check={check} signedIn={status?.signed_in} />
          </Row>
          {!provider.installed && <InstallRow provider={provider} machineName={machineName} wait={waitForInstall} />}
          {canCheck && (
            <CheckRow
              provider={provider}
              machineName={machineName}
              check={check}
              onCheck={() => void runCheck(provider.id)}
            />
          )}
          {provider.installed && online && canSignInFromApp(machine, provider.id) && (
            <SignInRow
              provider={provider}
              machine={machine}
              signedIn={status?.signed_in}
              onSignedIn={() => void onStatus?.()}
            />
          )}
          {provider.installed && version && <Row label="Version">{version}</Row>}
          {provider.installed && status && (
            <UpdateRow provider={provider} status={status} onUpdate={() => void update(provider)} />
          )}
        </SectionCard>
      </div>

      {provider.installed && provider.models.length > 0 && (
        <div className="mt-8">
          <SectionHeading>Models</SectionHeading>
          <div className="custom-scrollbar max-h-80 divide-y divide-border/50 overflow-y-auto rounded-xl border border-border/60 bg-foreground/[0.03]">
            {provider.models.map((model) => (
              <div key={model.id} className="flex items-baseline gap-4 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{model.label}</span>
                {model.id !== model.label && (
                  <span className="min-w-0 truncate text-[11px] text-muted-foreground/70">{model.id}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {provider.source === 'config' && canConfigure && (
        <div className="mt-8">
          <SectionCard>
            <Row
              label="Remove provider"
              hint={`Takes it out of the Vicoa config on ${machineName}.${provider.installed ? ' Its CLI stays installed.' : ''}`}
            >
              <SoftButton disabled={removing !== null} onClick={() => setConfirmingRemove(true)}>
                {removing ? 'Removing' : 'Remove'}
              </SoftButton>
            </Row>
          </SectionCard>
          <ConfirmDialog
            open={confirmingRemove}
            onOpenChange={setConfirmingRemove}
            title={`Remove ${provider.label}`}
            description={`New sessions on ${machineName} can't use it until you add it again.`}
            confirmLabel="Remove"
            onConfirm={() => {
              setRemoving(provider);
              void onRemove(provider).then((removed) => !removed && setRemoving(null));
            }}
          />
        </div>
      )}
    </section>
  );
}

function useInstallWait(installed: boolean, onScanAgents: () => Promise<void>, onFound: () => void) {
  const [waiting, setWaiting] = useState(false);
  const latest = useRef({ onScanAgents, onFound });
  useEffect(() => {
    latest.current = { onScanAgents, onFound };
  });
  useEffect(() => {
    if (!waiting) return;
    if (installed) {
      setWaiting(false);
      latest.current.onFound();
      return;
    }
    const scan = window.setInterval(() => {
      latest.current.onScanAgents().catch(() => {
        // The next scan asks again.
      });
    }, SCAN_AGAIN_MS);
    const giveUp = window.setTimeout(() => setWaiting(false), INSTALL_WAIT_MS);
    return () => {
      window.clearInterval(scan);
      window.clearTimeout(giveUp);
    };
  }, [installed, waiting]);
  return { waiting, start: () => setWaiting(true) };
}

function SoftButton({
  disabled,
  onClick,
  children,
}: {
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="soft"
      className="cursor-pointer gap-1.5 rounded-lg px-4 text-[13px] has-[>svg]:px-3.5"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function InstallRow({
  provider,
  machineName,
  wait,
}: {
  provider: MachineProvider;
  machineName: string;
  wait: { waiting: boolean; start: () => void };
}) {
  const { launcher, url } = installTarget(provider);
  return (
    <Row
      label={`Install ${launcher ?? provider.label}`}
      hint={
        wait.waiting ? (
          <span className="flex items-center gap-1.5">
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            Waiting for it to show up on {machineName}
          </span>
        ) : launcher ? (
          `${provider.label} runs on ${launcher}, which ${machineName} doesn't have.`
        ) : (
          `It shows up here once ${machineName} has it.`
        )
      }
    >
      {url && (
        <SoftButton
          onClick={() => {
            openExternalUrl(url);
            wait.start();
          }}
        >
          Install
          <ExternalLink className="size-3.5" />
        </SoftButton>
      )}
    </Row>
  );
}

function StatusValue({
  provider,
  online,
  check,
  signedIn,
}: {
  provider: MachineProvider;
  online: boolean;
  check: ProviderCheck | undefined;
  signedIn: boolean | undefined;
}) {
  if (!provider.installed) return 'Not installed';
  if (check?.running) {
    return (
      <span className="flex items-center gap-2">
        <Loader2 className="h-3 w-3 animate-spin" />
        Checking
      </span>
    );
  }
  if (check?.ok === false || signedIn === false) {
    return (
      <span className="flex items-center gap-2 text-danger">
        <span className="h-1.5 w-1.5 rounded-full bg-danger" />
        {check?.ok === false ? failedCheckLabel(check) : SIGN_IN_NEEDED}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      <OnlineDot online={online} />
      {check?.ok || provider.models.length > 0 ? 'Ready' : 'Installed'}
    </span>
  );
}

function SignInRow({
  provider,
  machine,
  signedIn,
  onSignedIn,
}: {
  provider: MachineProvider;
  machine: MachineSummary;
  signedIn: boolean | undefined;
  onSignedIn: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Row
        label={signedIn ? 'Account' : `Sign in to ${provider.label}`}
        hint={signedIn && 'Signed in. Do it again if it expired, or to switch accounts.'}
      >
        <SoftButton onClick={() => setOpen(true)}>{signedIn ? 'Sign in again' : 'Sign in'}</SoftButton>
      </Row>
      {open && (
        <AgentSignInDialog
          agentId={provider.id}
          agentLabel={provider.label}
          machine={machine}
          onSignedIn={onSignedIn}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function CheckRow({
  provider,
  machineName,
  check,
  onCheck,
}: {
  provider: MachineProvider;
  machineName: string;
  check: ProviderCheck | undefined;
  onCheck: () => void;
}) {
  if (check?.ok !== false) {
    return (
      <Row label="Check that it works" hint={`Starts ${provider.label} once on ${machineName}.`}>
        <SoftButton disabled={check?.running} onClick={onCheck}>
          Check
        </SoftButton>
      </Row>
    );
  }
  const again = <SoftButton onClick={onCheck}>Check again</SoftButton>;
  if (!check.auth_required) {
    return (
      <Row
        label={failedCheckStage(check)}
        hint={check.error}
        // `check.error` already ends with the last of these lines.
        output={check.stderr && check.stderr.length > 1 ? check.stderr.join('\n') : undefined}
      >
        {again}
      </Row>
    );
  }
  const guideUrl = check.auth_command ? undefined : setupGuideUrl(provider);
  return (
    <>
      <Row
        label={`Sign in to ${provider.label}`}
        hint={
          check.auth_command ? (
            <>
              Run <code className={cn(CODE_FONT, 'text-foreground')}>{check.auth_command}</code> on {machineName}, then
              check again.
            </>
          ) : (
            (check.auth_message ?? `Use its CLI on ${machineName}, then check again.`)
          )
        }
      >
        {again}
      </Row>
      {guideUrl && (
        <Row label="Setup guide">
          <SoftButton onClick={() => openExternalUrl(guideUrl)}>
            Open
            <ExternalLink className="size-3.5" />
          </SoftButton>
        </Row>
      )}
    </>
  );
}

function UpdateRow({
  provider,
  status,
  onUpdate,
}: {
  provider: MachineProvider;
  status: AgentStatus;
  onUpdate: () => void;
}) {
  const { latest, update } = status;
  if (update?.phase === 'running') {
    return (
      <Row label={`Updating ${provider.label}`} hint="This can take a few minutes.">
        <Loader2 className="size-4 animate-spin" />
      </Row>
    );
  }
  if (update?.phase === 'failed') {
    return (
      <Row label="Couldn't update" problem hint={update.error} output={update.output}>
        {latest && <SoftButton onClick={onUpdate}>Try again</SoftButton>}
      </Row>
    );
  }
  if (latest) {
    return (
      <Row
        label="Update available"
        hint={update ? `The updater finished, but it didn't install ${latest}.` : latest}
        output={update?.output}
      >
        <SoftButton onClick={onUpdate}>Update</SoftButton>
      </Row>
    );
  }
  return update ? <Row label="Updated" hint="Running sessions keep the version they started with." /> : null;
}
