'use client';

import { useSyncExternalStore } from 'react';
import { workspaceWidth, type WorkspaceWidth } from '@/lib/workspace/width';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

function read(): WorkspaceWidth {
  return workspaceWidth(window.innerWidth);
}

/** The window's width class, following resizes. The server renders wide. */
export function useWorkspaceWidth(): WorkspaceWidth {
  return useSyncExternalStore<WorkspaceWidth>(subscribe, read, () => 'wide');
}
