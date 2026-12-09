'use client';

import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';

// The workspace is the browser's own (its layout is stored there), so it is
// drawn once the page is live rather than on the server, which would lay it
// out with ids the browser doesn't share. Loaded apart from this layout, so
// the new-session page under it hydrates as it always has.
const WorkspaceShell = dynamic(
  () => import('@/components/workspace/workspace-shell').then((m) => m.WorkspaceShell),
  { ssr: false },
);

/**
 * /dashboard/sessions/*. A session opens in its workspace: tabs and groups
 * around its chat. The workspace lives here, above `[instanceId]`, so moving
 * between sessions keeps it (and the terminals, file buffers and layout it
 * holds) instead of building it again. The new-session page has no instance
 * and renders as itself.
 */
export default function SessionsLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ instanceId?: string }>();
  const instanceId = typeof params.instanceId === 'string' ? params.instanceId : null;
  if (!instanceId) return <>{children}</>;
  return <WorkspaceShell instanceId={instanceId} />;
}
