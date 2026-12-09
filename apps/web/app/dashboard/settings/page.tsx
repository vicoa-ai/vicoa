'use client';

import { useMemo, useState, useEffect, type FormEvent, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import useSWR, { useSWRConfig } from 'swr';
import { ChevronRight, Loader2, LogOut, Trash2, PlayCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ProjectSettingsPane } from '@/components/dashboard/project-settings-pane';
import { ProjectIcon } from '@/components/dashboard/task-ui';
import { AvatarEditor } from '@/components/dashboard/avatar-editor';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { createClient } from '@/lib/auth/supabase-client';
import { isBuiltinAuth } from '@/lib/auth/auth-provider';
import { signOutBrowser } from '@/lib/auth/sign-out';
import { getBackendAPI, type ProjectResponse } from '@/lib/backend-api';
import { useProjects } from '@/lib/use-projects';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog';
import { BillingSettingsSection } from './billing-settings-section';
import { OnboardingModal, ONBOARDING_KEY } from '@/components/dashboard/onboarding-modal';
import { DesktopSettings } from '@/components/dashboard/desktop-settings';
import { ProvidersSettingsSection } from '@/components/dashboard/providers-settings-section';
import { MachinesSettingsSection } from '@/components/dashboard/machines-settings-section';
import { PluginsSettingsSection } from '@/components/dashboard/plugins-settings-section';
import { TasksSettingsSection } from '@/components/dashboard/tasks-settings-section';
import { TeamsSettingsSection } from '@/components/dashboard/teams-settings-section';
import { ThemeSelect } from '@/components/plugins/theme-select';
import { Switch } from '@/components/ui/switch';
import { setWorkspaceLayoutEnabled, useWorkspaceLayoutEnabled } from '@/lib/workspace/flag';
import {
  SIDEBAR_NAV_ITEMS,
  setSidebarNavItemHidden,
  useHiddenSidebarNavItems,
} from '@/lib/sidebar-nav-pref';
import {
  projectSettingsHref,
  projectSettingsSection,
} from '@/lib/project-settings-route';

// Desktop builds swap the whole settings surface: the shell renders the
// settings nav in the left panel and this page renders only the tab content.
const IS_DESKTOP = process.env.NEXT_PUBLIC_VICOA_DESKTOP === '1';

const fetcher = (url: string) => fetch(url).then((res) => {
  if (!res.ok) {
    if (res.status === 401) return null;
    throw new Error('Failed to fetch');
  }
  return res.json();
});

type SupabaseUser = {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  role?: string;
  /** Backend avatar fields, threaded through /api/supabase-user. */
  avatarImageUri?: string | null;
  avatarEmoji?: string | null;
  updatedAt?: string | null;
};

const tabs = [
  { id: 'profile', label: 'Profile' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'providers', label: 'Providers' },
  { id: 'machines', label: 'Machines' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'teams', label: 'Teams' },
  { id: 'billing', label: 'Billing' },
  { id: 'account', label: 'Account' }
] as const;

const defaultTab = tabs[0].id;

function SettingsContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const { data: supabaseUser } = useSWR<SupabaseUser | null>('/api/supabase-user', fetcher);
  // The Projects nav lists real DB projects (identity source of truth), not
  // session-derived groups — so it works on web even without a live session.
  // Archived ones ride along under a collapsed group so Unarchive / Delete
  // stay reachable. The shared list, so a pane mutation shows here at once.
  const { projects } = useProjects();
  const dbProjects = useMemo(() => projects ?? [], [projects]);
  const [showArchived, setShowArchived] = useState(false);
  const activeProjects = useMemo(() => dbProjects.filter((p) => !p.is_archived), [dbProjects]);
  const archivedProjects = useMemo(() => dbProjects.filter((p) => p.is_archived), [dbProjects]);

  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);

  const handleReplayOnboarding = () => {
    localStorage.removeItem(ONBOARDING_KEY);
    setShowOnboarding(true);
  };

  // A `?tab=project` (with machineId+dir params) selects the per-project pane;
  // otherwise it's one of the static top-level tabs (default: profile).
  const activeTab = useMemo(() => {
    const tabFromParams = searchParams.get('tab');
    if (tabFromParams === 'project') return 'project';
    return tabs.some((tab) => tab.id === tabFromParams) ? tabFromParams! : defaultTab;
  }, [searchParams]);

  const projectId = searchParams.get('projectId') ?? '';
  const projectSection = projectSettingsSection(searchParams.get('section'));

  // Landing on an archived project's pane opens the group so its row is visible.
  useEffect(() => {
    if (activeTab === 'project' && archivedProjects.some((p) => p.id === projectId)) {
      setShowArchived(true);
    }
  }, [activeTab, archivedProjects, projectId]);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await signOutBrowser();
      router.push('/');
    } catch (error) {
      console.error('Failed to sign out', error);
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (isDeletingAccount) return;
    setIsDeletingAccount(true);
    setDeleteError(null);
    try {
      const backendAPI = getBackendAPI(true);
      await backendAPI.deleteUserAccount();

      await signOutBrowser();
      setIsDeleteDialogOpen(false);
      router.push('/');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete account.';
      setDeleteError(message);
    } finally {
      setIsDeletingAccount(false);
    }
  };

  const getNavHref = (tabId: string) => {
    const params = new URLSearchParams(searchParams.toString());
    // Drop the per-pane params so a static tab never carries a stale
    // project id / section / team id over from another pane.
    params.delete('projectId');
    params.delete('section');
    params.delete('teamId');
    if (tabId === defaultTab) {
      params.delete('tab');
      const qs = params.toString();
      return qs ? `/dashboard/settings?${qs}` : '/dashboard/settings';
    }
    params.set('tab', tabId);
    return `/dashboard/settings?${params.toString()}`;
  };

  const projectRow = (project: ProjectResponse) => {
    const active = activeTab === 'project' && projectId === project.id;
    return (
      <Link
        key={project.id}
        href={projectSettingsHref(project.id)}
        className={cn(
          'flex items-center gap-2 rounded-lg px-4 py-2 text-sm transition-colors',
          active
            ? 'bg-muted text-foreground font-medium'
            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          project.is_archived && 'opacity-70',
        )}
        scroll={false}
      >
        <ProjectIcon project={project} className="size-4" />
        <span className="truncate">{project.name}</span>
      </Link>
    );
  };


  return (
    <>
      {showOnboarding && <OnboardingModal forceShow isOnboard={false} onClose={() => setShowOnboarding(false)} />}
    <div className="flex-1 font-mono">
      <div className="w-full max-w-5xl mx-auto px-4 lg:px-6 py-6 lg:py-10">
        <div className="mb-8">
          <h1 className="text-2xl tracking-tight text-foreground">
            Settings
          </h1>
          {/* <p className="text-sm text-muted-foreground mt-2">
            Manage your profile, account access, and billing information.
          </p> */}
        </div>
        <div className="flex flex-col lg:flex-row gap-8">
          <nav className="lg:w-48 shrink-0 space-y-4">
            <div className="rounded-xl border border-border/70 bg-card p-1">
              {tabs.map((tab) => (
                <Link
                  key={tab.id}
                  href={getNavHref(tab.id)}
                  className={cn(
                    'block rounded-lg px-4 py-2 text-sm transition-colors',
                    activeTab === tab.id
                      ? 'bg-muted text-foreground font-medium'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  )}
                  scroll={false}
                >
                  {tab.label}
                </Link>
              ))}
            </div>
            {dbProjects.length > 0 && (
              <div>
                <div className="px-2 pb-1.5 text-xs font-light text-muted-foreground/70">
                  Projects
                </div>
                <div className="rounded-xl border border-border/70 bg-card p-1">
                  {activeProjects.map(projectRow)}
                  {archivedProjects.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowArchived((v) => !v)}
                        aria-expanded={showArchived}
                        className="flex w-full cursor-pointer items-center gap-1 px-3 pt-2 pb-1 text-xs font-light text-muted-foreground/70 transition-colors hover:text-foreground"
                      >
                        <ChevronRight
                          className={cn('h-3 w-3 transition-transform', showArchived && 'rotate-90')}
                        />
                        Archived
                        <span className="text-muted-foreground/50">{archivedProjects.length}</span>
                      </button>
                      {showArchived && archivedProjects.map(projectRow)}
                    </>
                  )}
                </div>
              </div>
            )}
          </nav>
          {/* min-w-0: a flex item's `min-width: auto` refuses to shrink below
              its content's min-content width, and a `truncate` row inside a
              scroll container reports the full untruncated line there — so
              without this one long label pushes the whole page sideways. */}
          <div className="min-w-0 flex-1 space-y-8">
            {activeTab === 'profile' && (
              <Card>
                <CardHeader>
                  <CardTitle>Profile</CardTitle>
                </CardHeader>
                <CardContent>
                  {typeof supabaseUser === 'undefined' ? (
                    <div className="flex items-center gap-3 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading profile information...
                    </div>
                  ) : supabaseUser ? (
                    <SupabaseProfileForm
                      user={supabaseUser}
                      onRefresh={() => mutate('/api/supabase-user')}
                    />
                  ) : (
                    <div className="text-sm text-muted-foreground">
                      Profile information is unavailable.
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {activeTab === 'appearance' && (
              <>
                <Card>
                  <CardHeader>
                    <CardTitle>Appearance</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <div className="space-y-1">
                        <p className="text-sm text-foreground">Theme</p>
                        <p className="text-xs text-muted-foreground">
                          Base mode, or a theme installed from a plugin
                        </p>
                      </div>
                      <ThemeSelect />
                    </div>
                  </CardContent>
                </Card>
                <SidebarItemsCard />
                <WorkspaceLayoutCard />
              </>
            )}

            {activeTab === 'account' && (
              <Card>
                <CardHeader>
                  <CardTitle>Account</CardTitle>
                </CardHeader>
                <CardContent className="space-y-8">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <p className="text-sm text-foreground">Show feature tour</p>
                    <Button onClick={handleReplayOnboarding} variant="outline">
                      <PlayCircle className="mr-2 h-4 w-4" />
                      Show
                    </Button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <p className="text-sm text-foreground">Log out of current device</p>
                    <Button onClick={handleLogout} variant="outline" disabled={isLoggingOut}>
                      {isLoggingOut ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Logging out
                        </>
                      ) : (
                        <>
                          <LogOut className="mr-2 h-4 w-4" />
                          Log out
                        </>
                      )}
                    </Button>
                  </div>


                  <div className="space-y-4 pt-2">
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                          <div className="space-y-1">
                            <p className="text-sm text-foreground">Delete your account</p>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="text-foreground"
                            aria-label="Delete account"
                            onClick={() => {
                              setDeleteError(null);
                              setIsDeleteDialogOpen(true);
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>

                        <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
                          <DialogContent>
                            <DialogHeader>
                              <DialogTitle>Delete account</DialogTitle>
                              <DialogDescription>
                                This action is permanent and cannot be undone. Are you sure you want
                                to continue?
                              </DialogDescription>
                            </DialogHeader>
                            <div className="space-y-4">
                              {deleteError && (
                                <p className="text-sm text-destructive">{deleteError}</p>
                              )}
                              <DialogFooter>
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => {
                                    if (!isDeletingAccount) {
                                      setDeleteError(null);
                                      setIsDeleteDialogOpen(false);
                                    }
                                  }}
                                  disabled={isDeletingAccount}
                                >
                                  Cancel
                                </Button>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  onClick={handleDeleteAccount}
                                  disabled={isDeletingAccount}
                                >
                                  {isDeletingAccount ? (
                                    <>
                                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                      Deleting
                                    </>
                                  ) : (
                                    'Delete account'
                                  )}
                                </Button>
                              </DialogFooter>
                            </div>
                          </DialogContent>
                        </Dialog>
                  </div>
                </CardContent>
              </Card>
            )}

            {activeTab === 'project' &&
              (projectId ? (
                <ProjectSettingsPane
                  projectId={projectId}
                  section={projectSection}
                  onSectionChange={(next) =>
                    router.replace(projectSettingsHref(projectId, next), { scroll: false })
                  }
                  onProjectDeleted={() => router.replace('/dashboard/settings')}
                />
              ) : (
                <div className="text-sm text-muted-foreground">
                  Pick a project from the list to edit its settings.
                </div>
              ))}

            {activeTab === 'tasks' && <TasksSettingsSection />}

            {activeTab === 'teams' && <TeamsSettingsSection />}

            {activeTab === 'providers' && <ProvidersSettingsSection />}

            {activeTab === 'machines' && <MachinesSettingsSection />}

            {activeTab === 'plugins' && <PluginsSettingsSection />}

            {activeTab === 'billing' && (
              <BillingSettingsSection checkoutSuccess={searchParams.get('checkout') === 'success'} />
            )}
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

/**
 * Which fixed nav rows the sidebar shows. Everything is on by default; turning a
 * row off only hides the shortcut — the page itself stays reachable by URL, and
 * Search keeps its ⌘K binding. The session list below the rows is not
 * configurable.
 */
function SidebarItemsCard() {
  const hiddenNav = useHiddenSidebarNavItems();
  // The preference is read post-mount, so hold the switches until it is in —
  // otherwise every row would flash "on" first.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sidebar</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {SIDEBAR_NAV_ITEMS.map((item) => (
          <div
            key={item.id}
            className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
          >
            <div className="space-y-1">
              <p className="text-sm text-foreground">{item.label}</p>
              <p className="text-xs text-muted-foreground">{item.description}</p>
            </div>
            <Switch
              checked={mounted ? !hiddenNav.has(item.id) : true}
              onCheckedChange={(checked) => setSidebarNavItemHidden(item.id, !checked)}
              aria-label={`Show ${item.label} in the sidebar`}
              disabled={!mounted}
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** The session workspace (tabs, groups beside the chat) while it is a preview. */
function WorkspaceLayoutCard() {
  const enabled = useWorkspaceLayoutEnabled();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="space-y-1">
            <p className="text-sm text-foreground">Tabs and split view (preview)</p>
            <p className="text-xs text-muted-foreground">
              Open changes, files, terminals and tasks as tabs beside a session&apos;s chat
            </p>
          </div>
          <Switch
            checked={enabled === true}
            onCheckedChange={setWorkspaceLayoutEnabled}
            aria-label="Tabs and split view"
            disabled={enabled === null}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  if (IS_DESKTOP) {
    return (
      <Suspense fallback={null}>
        <DesktopSettings />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={
      <div className="flex-1 font-mono">
        <div className="w-full max-w-5xl mx-auto px-4 lg:px-6 py-6 lg:py-10">
          <div className="mb-8">
            <h1 className="text-2xl tracking-tight text-foreground">
              Settings
            </h1>
          </div>
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading settings...
          </div>
        </div>
      </div>
    }>
      <SettingsContent />
    </Suspense>
  );
}

type SupabaseProfileFormProps = {
  user: SupabaseUser;
  onRefresh: () => Promise<unknown>;
};

function SupabaseProfileForm({ user, onRefresh }: SupabaseProfileFormProps) {
  const [name, setName] = useState(user.name ?? '');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setName(user.name ?? '');
  }, [user.name]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Name is required.');
      setSuccess(null);
      return;
    }

    setIsSaving(true);
    setError(null);
    setSuccess(null);

    try {
      // The `profiles` table is Supabase's copy of the display name. A
      // built-in-provider deployment has no Supabase at all — the backend
      // `syncUser` call below is the only write it needs.
      if (!isBuiltinAuth()) {
        const supabase = createClient();
        const timestamp = new Date().toISOString();

        const { error: upsertError } = await supabase
          .from('profiles')
          .upsert(
            { id: user.id, display_name: trimmedName, updated_at: timestamp },
            { onConflict: 'id' }
          );

        if (upsertError) {
          const message = upsertError.message.toLowerCase();
          if (message.includes('column') && message.includes('id')) {
            const { error: fallbackError } = await supabase
              .from('profiles')
              .upsert(
                { user_id: user.id, display_name: trimmedName, updated_at: timestamp },
                { onConflict: 'user_id' }
              );
            if (fallbackError) {
              throw new Error(fallbackError.message);
            }
          } else {
            throw new Error(upsertError.message);
          }
        }
      }

      const backendAPI = getBackendAPI(true);
      try {
        await backendAPI.syncUser({
          id: user.id,
          email: user.email,
          display_name: trimmedName
        });
      } catch (apiError) {
        const detail =
          apiError instanceof Error && apiError.message
            ? apiError.message
            : 'Failed to sync account.';
        throw new Error(detail);
      }

      try {
        await onRefresh();
      } catch (refreshError) {
        console.error('Failed to refresh Supabase user cache:', refreshError);
      }
      setName(trimmedName);
      setSuccess('Profile updated successfully.');
    } catch (syncError) {
      const message = syncError instanceof Error ? syncError.message : 'Failed to save changes.';
      setError(message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleUploadAvatar = async (file: File) => {
    await getBackendAPI(true).uploadMyAvatar(file);
    await onRefresh();
  };

  const handleRemoveAvatar = async () => {
    await getBackendAPI(true).deleteMyAvatar();
    await onRefresh();
  };

  const handleSetAvatarEmoji = async (emoji: string | null) => {
    await getBackendAPI(true).updateMyAvatarEmoji(emoji);
    await onRefresh();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Identity first: the photo is what other people see of this account. */}
      <AvatarEditor
        principal={{
          type: 'user',
          id: user.id,
          name: user.name || user.email,
          avatarImageUri: user.avatarImageUri,
          emoji: user.avatarEmoji,
          updatedAt: user.updatedAt,
        }}
        onUploadImage={handleUploadAvatar}
        onRemoveImage={handleRemoveAvatar}
        onSetEmoji={(emoji) => handleSetAvatarEmoji(emoji)}
        onClearEmoji={() => handleSetAvatarEmoji(null)}
      />
      <div className="grid gap-4">
        <div className="space-y-2">
          <Label htmlFor="supabase-name">Full name</Label>
          <Input
            id="supabase-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Enter your name"
            required
            className="border-transparent bg-muted focus-visible:border-border focus-visible:ring-0 shadow-none"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="supabase-email">Email</Label>
          <Input
            id="supabase-email"
            value={user.email}
            disabled
            className="border-0 bg-muted focus-visible:ring-0 focus-visible:border-0 shadow-none"
          />
        </div>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {success && <p className="text-sm text-success">{success}</p>}
      <Button type="submit" disabled={isSaving}>
        {isSaving ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Saving
          </>
        ) : (
          'Save changes'
        )}
      </Button>
    </form>
  );
}
