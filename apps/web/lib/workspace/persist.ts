/**
 * A workspace's layout, saved per workspace on this device (never synced).
 * Read through zod: anything that doesn't parse, or a version this build
 * doesn't know, falls back to the default layout rather than half-loading.
 * A tab of a kind this build doesn't know (written by a newer one) is
 * dropped on its own, so the rest of the layout survives a downgrade.
 */

import { z } from 'zod';
import {
  LAYOUT_VERSION,
  allGroups,
  fixLayout,
  type Group,
  type LayoutNode,
  type Split,
  type Tab,
  type TabRef,
  type WorkspaceLayout,
} from './layout';

const STORAGE_PREFIX = 'vicoa.workspace-layout.';

export function layoutStorageKey(workspaceKey: string): string {
  return `${STORAGE_PREFIX}${workspaceKey}`;
}

/** Where the workspace's Files tree keeps the folders it has open. */
export function treeStorageKey(workspaceKey: string): string {
  return `vicoa.workspace-tree.${workspaceKey}`;
}

const id = z.string().min(1).max(200);

const tabRefSchema: z.ZodType<TabRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chat'), instanceId: id }),
  z.object({
    kind: z.literal('new-chat'),
    draftId: id,
    taskId: id.optional(),
    subtaskIds: z.array(id).max(200).optional(),
    side: z.literal(true).optional(),
    agent: id.optional(),
  }),
  z.object({ kind: z.literal('changes') }),
  z.object({ kind: z.literal('files') }),
  z.object({ kind: z.literal('tasks') }),
  z.object({
    kind: z.literal('file'),
    path: z.string().min(1).max(4096),
    mode: z.enum(['edit', 'diff']),
    baseRef: z
      .union([
        z.enum(['HEAD', 'index']),
        z.object({
          commit: z.string().regex(/^[0-9a-f]{7,64}$/),
          branch: z.string().min(1).max(1000),
          path: z.string().min(1).max(4096).optional(),
        }),
      ])
      .optional(),
    repo: z.string().min(1).max(4096).optional(),
  }),
  z.object({ kind: z.literal('terminal'), terminalId: id }),
  z.object({ kind: z.literal('browser'), browserId: id }),
  z.object({ kind: z.literal('task'), taskId: id }),
  z.object({ kind: z.literal('automation'), automationId: id }),
  z.object({ kind: z.literal('session'), instanceId: id }),
  z.object({ kind: z.literal('history') }),
  z.object({ kind: z.literal('agent'), agentProfileId: id, view: z.enum(['instructions', 'memory']).optional() }),
  z.object({
    kind: z.literal('local-session'),
    machineId: id,
    agent: id,
    nativeId: id,
    title: z.string().max(1000),
    projectDir: z.string().min(1).max(4096).optional(),
  }),
]);

const tabSchema: z.ZodType<Tab> = z.object({
  id,
  ref: tabRefSchema,
  preview: z.boolean().optional(),
});

/** Tabs parsed one by one: an unknown kind drops that tab, not the layout. */
const tabsSchema = z.array(z.unknown()).transform((items): Tab[] =>
  items.flatMap((item) => {
    const parsed = tabSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  }),
);

const groupSchema: z.ZodType<Group, z.ZodTypeDef, unknown> = z.object({
  type: z.literal('group'),
  id,
  tabs: tabsSchema,
  activeTabId: z.string().nullable(),
  side: z.boolean().optional(),
  main: z.boolean().optional(),
});

const nodeSchema: z.ZodType<LayoutNode, z.ZodTypeDef, unknown> = z.lazy(() =>
  z.union([groupSchema, splitSchema]),
);

const splitSchema: z.ZodType<Split, z.ZodTypeDef, unknown> = z.object({
  type: z.literal('split'),
  id,
  direction: z.enum(['row', 'column']),
  children: z.array(nodeSchema).min(1),
  sizes: z.array(z.number()),
});

const layoutSchema = z.object({
  version: z.literal(LAYOUT_VERSION),
  root: nodeSchema,
  focusedGroupId: z.string(),
  sideHidden: z.boolean(),
  sideSize: z.number().min(0.1).max(0.9).optional(),
});

function idsUnique(root: LayoutNode): boolean {
  const seen = new Set<string>();
  const visit = (node: LayoutNode): boolean => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    if (node.type === 'split') return node.children.every(visit);
    return node.tabs.every((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  };
  return visit(root);
}

/** A stored layout from its JSON text, or null when there is none to use. */
export function parseLayout(raw: string | null): WorkspaceLayout | null {
  if (raw === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null; // Not JSON: treat as absent.
  }
  const parsed = layoutSchema.safeParse(json);
  if (!parsed.success || !idsUnique(parsed.data.root)) return null;
  const { sideSize, ...rest } = parsed.data;
  return fixLayout({ ...rest, ...(sideSize !== undefined ? { sideSize } : {}) });
}

/** JSON text for a layout. View state (the maximized group) is not kept. */
export function serializeLayout(layout: WorkspaceLayout): string {
  const { maximizedGroupId: _view, ...stored } = layout;
  return JSON.stringify(stored);
}

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem' | 'removeItem'>;

export function loadLayout(storage: ReadStorage, workspaceKey: string): WorkspaceLayout | null {
  try {
    return parseLayout(storage.getItem(layoutStorageKey(workspaceKey)));
  } catch {
    return null; // Storage blocked: start from the default.
  }
}

export function saveLayout(storage: WriteStorage, workspaceKey: string, layout: WorkspaceLayout): void {
  try {
    storage.setItem(layoutStorageKey(workspaceKey), serializeLayout(layout));
  } catch {
    // Storage full or blocked: the layout just won't come back next time.
  }
}

/** How many tabs a layout holds, across every group. */
export function tabCount(layout: WorkspaceLayout): number {
  return allGroups(layout.root).reduce((n, g) => n + g.tabs.length, 0);
}
