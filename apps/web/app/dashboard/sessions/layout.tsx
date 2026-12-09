'use client';

import { useParams } from 'next/navigation';
import { WorkspaceShell } from '@/components/workspace/workspace-shell';
import { useWorkspaceLayoutEnabled } from '@/lib/workspace/flag';

/**
 * /dashboard/sessions/*. With the workspace layout turned on, a session opens
 * in the workspace: tabs and groups around its chat. The workspace lives here,
 * above `[instanceId]`, so moving between sessions keeps it (and the terminals,
 * file buffers and layout it holds) instead of building it again.
 *
 * Off (the default until the layout ships), the page renders as before. The
 * new-session page has no instance and always renders as itself.
 */
export default function SessionsLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ instanceId?: string }>();
  const instanceId = typeof params.instanceId === 'string' ? params.instanceId : null;
  const enabled = useWorkspaceLayoutEnabled();
  if (!instanceId) return <>{children}</>;
  // The preference lives in the browser: render nothing for the moment it
  // takes to read it, rather than the other layout first.
  if (enabled === null) return null;
  if (enabled) return <WorkspaceShell instanceId={instanceId} />;
  return <>{children}</>;
}
