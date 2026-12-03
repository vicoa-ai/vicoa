'use client';

/**
 * "Set project location": link a project to its folder on one machine.
 *
 * A project spans machines, but where its code lives is per machine
 * (`project_directories`), so a machine that just connected has none of the
 * user's projects set up. The new-session folder picker lists those under
 * "Project folder not set up on <machine>" and opens this dialog for one; project Settings
 * opens it from "Set location on a machine". It starts from where the project
 * lives on the user's other machines (`suggestedProjectLocation`), checks that the
 * folder exists on this one while the user types, and offers the desktop's
 * native folder dialog for its own machine or a folder browser over RPC for
 * any other. Saving links the folder, which also files the sessions that
 * already ran there under the project.
 *
 * For a project with a git remote it also checks what the folder holds: a
 * checkout of another repo, or no checkout at all, gets a warning (not a
 * refusal: forks, mirrors and copies are legitimate). A folder that isn't
 * there yet gets the `git clone` command for it, and in the composer a
 * terminal on that machine with the command typed in, so git's own prompts
 * (key passphrase, host key, login) and errors reach the user as they are.
 */

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, FolderOpen, FolderSearch, Loader2, SquareTerminal } from 'lucide-react';

import { homeRelative, MachineFolderBrowser } from '@/components/dashboard/machine-folder-browser';
import { ProjectIcon } from '@/components/dashboard/task-ui';
import { rpcGitIdentity, rpcListFiles } from '@/components/files-git-panel/rpc';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  getBackendAPI,
  refusalReason,
  type MachineSummary,
  type ProjectResponse,
} from '@/lib/backend-api';
import { getDesktopShellBridge } from '@/lib/desktop-shell';
import { gitCloneCommand, gitRemoteLabel, sameGitRemote } from '@/lib/git-remote';
import { machineDisplayName } from '@/lib/machine-display';
import { suggestedProjectLocation, tildePath } from '@/lib/project-paths';
import { isMachineOnline } from '@/lib/session-liveness';
import { toast } from '@/lib/toast';
import { useIsLocalMachine } from '@/lib/use-is-local-machine';
import { replaceCachedProject } from '@/lib/use-projects';
import { RpcError } from '@/lib/ws-client';
import { cn } from '@/lib/utils';

/** What the machine says about a typed folder. `unknown` covers an older
 * daemon and any failure to ask: it never blocks saving. */
type FolderCheck = 'checking' | 'found' | 'missing' | 'not_a_folder' | 'unknown';

async function checkFolder(machineId: string, path: string): Promise<FolderCheck> {
  try {
    // Listing the folder itself is the existence check: `list-files` answers
    // `path_not_found` / `not_a_directory` for anything that isn't one.
    await rpcListFiles(machineId, path, '');
    return 'found';
  } catch (err) {
    if (err instanceof RpcError) {
      if (err.code === 'path_not_found') return 'missing';
      if (err.code === 'not_a_directory') return 'not_a_folder';
    }
    return 'unknown';
  }
}

/** What a found folder holds, for a project with a remote. `unknown` covers
 * an older daemon, any failure to ask, and nothing to compare. */
type FolderIdentity =
  | { kind: 'unknown' }
  | { kind: 'not_repo' }
  | { kind: 'other_repo'; remote: string };

async function checkIdentity(
  machineId: string,
  path: string,
  project: ProjectResponse,
): Promise<FolderIdentity> {
  const projectRemote = project.git_remote_url;
  if (!projectRemote) return { kind: 'unknown' };
  try {
    const found = await rpcGitIdentity(machineId, path);
    if (!found.is_repo) return { kind: 'not_repo' };
    // A checkout with no origin can't be told apart: say nothing.
    if (found.remote && !sameGitRemote(projectRemote, found.remote, project.git_remote_key)) {
      return { kind: 'other_repo', remote: found.remote };
    }
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/** The folder typed for a (project, machine) before the user left to clone
 * it, so coming back to set the location picks up where they were. Lives as
 * long as the page. */
const cloneDrafts = new Map<string, string>();

export interface SetProjectLocationTarget {
  project: ProjectResponse;
  machine: MachineSummary;
}

export function SetProjectLocationDialog({
  target,
  machines,
  onClose,
  onLinked,
  onUseMachine,
  onOpenTerminal,
}: {
  /** What to set up, and on which machine; null keeps the dialog closed. */
  target: SetProjectLocationTarget | null;
  /** The user's machines: where the project already lives, for the starting
   * folder and the "already set up on" line. */
  machines: readonly MachineSummary[];
  onClose: () => void;
  /** After the link is saved, with the project as the server returned it. */
  onLinked: (project: ProjectResponse, path: string) => void;
  /** The new-session page: start on another machine where the project is
   * already set up, instead. Leave out where that makes no sense. */
  onUseMachine?: (machineId: string, path: string) => void;
  /** Where there is a terminal to open (the new-session page): open one on
   * `machineId` with `command` typed in, not run. The dialog closes first. */
  onOpenTerminal?: (machineId: string, command: string) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {target && (
          <LocationForm
            // A fresh form per project/machine, so no draft leaks between them.
            key={`${target.project.id}:${target.machine.machine_id}`}
            target={target}
            machines={machines}
            onClose={onClose}
            onLinked={onLinked}
            onUseMachine={onUseMachine}
            onOpenTerminal={onOpenTerminal}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function LocationForm({
  target: { project, machine },
  machines,
  onClose,
  onLinked,
  onUseMachine,
  onOpenTerminal,
}: {
  target: SetProjectLocationTarget;
  machines: readonly MachineSummary[];
  onClose: () => void;
  onLinked: (project: ProjectResponse, path: string) => void;
  onUseMachine?: (machineId: string, path: string) => void;
  onOpenTerminal?: (machineId: string, command: string) => void;
}) {
  const machineName = machineDisplayName(machine);
  const online = isMachineOnline(machine);
  const existing = project.directories.find((d) => d.machine_id === machine.machine_id)?.local_path;
  const [suggested] = useState(
    () => existing ?? suggestedProjectLocation(project, machine.machine_id, machines) ?? '',
  );
  const draftKey = `${project.id}:${machine.machine_id}`;
  const [draft, setDraft] = useState(() => cloneDrafts.get(draftKey) ?? suggested);
  const [check, setCheck] = useState<FolderCheck>('unknown');
  const [identity, setIdentity] = useState<FolderIdentity>({ kind: 'unknown' });
  const [copied, setCopied] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [saving, setSaving] = useState(false);

  // The native folder dialog picks on the machine the app runs on, so it is
  // only offered when that is the machine being set up.
  const isLocal = useIsLocalMachine(machine.machine_id);

  // Ask the machine about the folder once typing settles.
  const path = draft.trim();
  useEffect(() => {
    if (!online || !path) {
      setCheck('unknown');
      return;
    }
    setCheck('checking');
    let cancelled = false;
    const timer = setTimeout(() => {
      void checkFolder(machine.machine_id, path).then((result) => {
        if (!cancelled) setCheck(result);
      });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [online, path, machine.machine_id]);

  // A folder that isn't there may be on its way (a clone in a terminal): look
  // again now and then, and when the window comes back into focus, so the line
  // turns to "Found" without the user retyping. Quietly: only a change shows.
  useEffect(() => {
    if (check !== 'missing' || !online || !path) return;
    let cancelled = false;
    const recheck = () => {
      void checkFolder(machine.machine_id, path).then((result) => {
        if (!cancelled && result !== 'missing') setCheck(result);
      });
    };
    const timer = setInterval(recheck, 4000);
    window.addEventListener('focus', recheck);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', recheck);
    };
  }, [check, online, path, machine.machine_id]);

  // A found folder of a project with a remote: is it a checkout of that repo?
  useEffect(() => {
    if (check !== 'found') {
      setIdentity({ kind: 'unknown' });
      return;
    }
    let cancelled = false;
    void checkIdentity(machine.machine_id, path, project).then((result) => {
      if (!cancelled) setIdentity(result);
    });
    return () => {
      cancelled = true;
    };
  }, [check, path, project, machine.machine_id]);

  // Where it is already set up, named in the hint and, on the new-session
  // page, offered as the machine to use instead.
  const elsewhere = useMemo(
    () =>
      project.directories
        .filter((d) => d.machine_id !== machine.machine_id)
        .map((d) => {
          const other = machines.find((m) => m.machine_id === d.machine_id);
          return {
            machineId: d.machine_id,
            name: d.machine_name ?? (other ? machineDisplayName(other) : 'another machine'),
            path: d.local_path,
            online: isMachineOnline(other),
          };
        }),
    [project.directories, machine.machine_id, machines],
  );
  const switchTo = onUseMachine ? elsewhere.find((d) => d.online) : undefined;

  const projectRemote = project.git_remote_url;
  const projectRepo = projectRemote ? gitRemoteLabel(projectRemote, project.git_remote_key) : null;
  // Not there yet, and the project says where to get it from.
  const cloneCommand =
    check === 'missing' && online && projectRemote && path ? gitCloneCommand(projectRemote, path) : null;

  const copyCloneCommand = () => {
    if (!cloneCommand) return;
    void navigator.clipboard.writeText(cloneCommand).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => toast.error("Couldn't copy the command"),
    );
  };

  const openCloneTerminal = () => {
    if (!cloneCommand || !onOpenTerminal) return;
    cloneDrafts.set(draftKey, path);
    onOpenTerminal(machine.machine_id, cloneCommand);
  };

  const blocked = check === 'missing' || check === 'not_a_folder';
  const canSave = !!path && !saving && !blocked && check !== 'checking';

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const localPath = tildePath(path, machine.home_dir);
    try {
      const updated = await getBackendAPI(true).setProjectDirectory(project.id, {
        machine_id: machine.machine_id,
        local_path: localPath,
      });
      replaceCachedProject(updated);
      cloneDrafts.delete(draftKey);
      onLinked(updated, localPath);
    } catch (err) {
      toast.error("Couldn't set the location", { description: refusalReason(err) });
    } finally {
      setSaving(false);
    }
  };

  const browseStart = (() => {
    const below = homeRelative(tildePath(path, machine.home_dir));
    if (below === null) return '';
    // Open the folder's parent, so its siblings are in view too.
    return below.split('/').slice(0, -1).join('/');
  })();

  return (
    <>
      <DialogHeader>
        <DialogTitle>Set project location</DialogTitle>
        <DialogDescription>
          Choose where {project.name} lives on {machineName}.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm">
          <ProjectIcon project={project} />
          <span className="truncate">{project.name}</span>
        </div>

        <div className="space-y-1.5">
          <div className="flex gap-2">
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void save();
                }
              }}
              placeholder="~/projects/my-app"
              spellCheck={false}
              autoFocus
              className="h-9 min-w-0 flex-1 font-mono text-xs md:text-xs"
            />
            {isLocal ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 shrink-0 cursor-pointer gap-1.5"
                onClick={() => {
                  void getDesktopShellBridge()
                    ?.pickFolder()
                    .then((picked) => {
                      if (picked) setDraft(tildePath(picked, machine.home_dir));
                    });
                }}
              >
                <FolderOpen className="size-3.5" />
                Choose folder
              </Button>
            ) : online ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={cn('h-9 shrink-0 cursor-pointer gap-1.5', browsing && 'bg-accent')}
                onClick={() => setBrowsing((b) => !b)}
              >
                <FolderSearch className="size-3.5" />
                Browse
              </Button>
            ) : null}
          </div>
          <FolderCheckLine
            check={check}
            online={online}
            machineName={machineName}
            hasPath={!!path}
            // Still the guess from another machine: not finding it there is
            // expected, not a mistake to flag.
            isSuggestion={!!suggested && path === suggested.trim()}
          />
          {identity.kind !== 'unknown' && projectRepo && (
            <p className="flex items-start gap-1 text-[11px] text-warning">
              <AlertTriangle className="mt-px size-3 shrink-0" />
              {identity.kind === 'other_repo'
                ? `This folder is a checkout of ${gitRemoteLabel(identity.remote)}, not ${projectRepo}.`
                : `This folder isn't a git checkout of ${projectRepo}.`}
            </p>
          )}
        </div>

        {cloneCommand && (
          <div className="space-y-1.5 rounded-md border bg-muted/40 p-2">
            <p className="text-[11px] text-muted-foreground">To put it there, clone it on {machineName}:</p>
            <div className="flex items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate font-mono text-[11px]" title={cloneCommand}>
                {cloneCommand}
              </code>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 cursor-pointer gap-1 px-1.5 text-[11px]"
                onClick={copyCloneCommand}
              >
                {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            {onOpenTerminal && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 cursor-pointer gap-1.5 text-xs"
                  onClick={openCloneTerminal}
                >
                  <SquareTerminal className="size-3.5" />
                  Open terminal on {machineName}
                </Button>
                <p className="text-[11px] text-muted-foreground/60">
                  The command is typed in for you to run. Set the location again once it has finished.
                </p>
              </>
            )}
          </div>
        )}

        {browsing && online && !isLocal && (
          <MachineFolderBrowser
            machineId={machine.machine_id}
            start={browseStart}
            onChoose={(chosen) => {
              setDraft(chosen);
              setBrowsing(false);
            }}
          />
        )}

        {elsewhere.length > 0 && (
          <p className="text-[11px] text-muted-foreground/60">
            {elsewhere
              .slice(0, 2)
              .map((d) => `On ${d.name} it's in ${d.path}.`)
              .join(' ')}
          </p>
        )}
      </div>

      <DialogFooter className="items-center gap-2 sm:justify-between">
        {switchTo && onUseMachine ? (
          <button
            type="button"
            onClick={() => onUseMachine(switchTo.machineId, switchTo.path)}
            className="cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Use {switchTo.name} instead
          </button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" className="cursor-pointer" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="cursor-pointer gap-1.5"
            disabled={!canSave}
            onClick={() => void save()}
          >
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            Set location
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function FolderCheckLine({
  check,
  online,
  machineName,
  hasPath,
  isSuggestion,
}: {
  check: FolderCheck;
  online: boolean;
  machineName: string;
  hasPath: boolean;
  isSuggestion: boolean;
}) {
  if (!hasPath) return null;
  if (!online) {
    return (
      <p className="text-[11px] text-muted-foreground">
        {machineName} is offline, so this folder can&apos;t be checked.
      </p>
    );
  }
  switch (check) {
    case 'checking':
      return <p className="text-[11px] text-muted-foreground">Looking on {machineName}…</p>;
    case 'found':
      return (
        <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <Check className="size-3" />
          Found on {machineName}.
        </p>
      );
    case 'missing':
      return isSuggestion ? (
        <p className="text-[11px] text-muted-foreground">
          It isn&apos;t at the same path on {machineName}. Browse or type where it is.
        </p>
      ) : (
        <p className="text-[11px] text-destructive">There&apos;s no folder at this path on {machineName}.</p>
      );
    case 'not_a_folder':
      return <p className="text-[11px] text-destructive">This path is a file, not a folder.</p>;
    default:
      return null;
  }
}
