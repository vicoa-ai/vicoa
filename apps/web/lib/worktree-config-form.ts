/**
 * Draft model for editing a repo's worktree setup/teardown config in a form
 * (worktree hooks only). The config file (`.vicoa/config.json` or root
 * `vicoa.json`) wraps the hooks under a `"worktree"` key; each hook is a single
 * command string OR an array of them.
 *
 * The draft is text (one command per line) plus the hook's ORIGINAL kind, so a
 * round-trip preserves whether the author wrote a string or an array and never
 * clobbers unrelated keys in the file (`applyDraftToConfig` merges into a base).
 */

export type LifecycleKind = 'string' | 'array' | 'missing';

export interface WorktreeConfigDraft {
  setupText: string;
  setupKind: LifecycleKind;
  teardownText: string;
  teardownKind: LifecycleKind;
}

/** One hook as the form shows it: one command per line, and how the file wrote it. */
function readHook(value: unknown): { text: string; kind: LifecycleKind } {
  if (typeof value === 'string') return { text: value, kind: 'string' };
  if (!Array.isArray(value)) return { text: '', kind: 'missing' };
  const commands = value.filter((command): command is string => typeof command === 'string');
  return { text: commands.join('\n'), kind: 'array' };
}

/**
 * The form's text back in the file's shape, or undefined when it holds no
 * command. A hook the file already had keeps its shape. A new one is a plain
 * string while it is a single command, an array once it has more.
 */
function writeHook(text: string, kind: LifecycleKind): string | string[] | undefined {
  const commands = text.split('\n').filter((line) => line.trim() !== '');
  if (commands.length === 0) return undefined;
  const asArray = kind === 'array' || (kind === 'missing' && commands.length > 1);
  return asArray ? commands : commands.join('\n');
}

/** Read the `{worktree:{setup,teardown}}` shape out of a parsed config object. */
export function configToDraft(config: unknown): WorktreeConfigDraft {
  const worktree =
    config && typeof config === 'object' && 'worktree' in config
      ? (config as { worktree?: unknown }).worktree
      : undefined;
  const wt = worktree && typeof worktree === 'object' ? (worktree as Record<string, unknown>) : {};
  const setup = readHook(wt.setup);
  const teardown = readHook(wt.teardown);
  return {
    setupText: setup.text,
    setupKind: setup.kind,
    teardownText: teardown.text,
    teardownKind: teardown.kind,
  };
}

/**
 * Merge the draft back into `base` (the parsed file, or null/undefined for a new
 * one), touching ONLY `worktree.setup`/`worktree.teardown` — every other key in
 * the file is preserved. An empty hook is deleted; an empty `worktree` object is
 * dropped too.
 */
export function applyDraftToConfig(draft: WorktreeConfigDraft, base: unknown): Record<string, unknown> {
  const baseObj = base && typeof base === 'object' ? (base as Record<string, unknown>) : {};
  const baseWorktree =
    baseObj.worktree && typeof baseObj.worktree === 'object'
      ? (baseObj.worktree as Record<string, unknown>)
      : {};

  const nextWorktree: Record<string, unknown> = { ...baseWorktree };
  const nextSetup = writeHook(draft.setupText, draft.setupKind);
  if (nextSetup === undefined) delete nextWorktree.setup;
  else nextWorktree.setup = nextSetup;
  const nextTeardown = writeHook(draft.teardownText, draft.teardownKind);
  if (nextTeardown === undefined) delete nextWorktree.teardown;
  else nextWorktree.teardown = nextTeardown;

  const result: Record<string, unknown> = { ...baseObj };
  if (Object.keys(nextWorktree).length === 0) delete result.worktree;
  else result.worktree = nextWorktree;
  return result;
}

/** True when the draft carries no setup and no teardown commands. */
export function isDraftEmpty(draft: WorktreeConfigDraft): boolean {
  return (
    draft.setupText.split('\n').every((l) => l.trim().length === 0) &&
    draft.teardownText.split('\n').every((l) => l.trim().length === 0)
  );
}
