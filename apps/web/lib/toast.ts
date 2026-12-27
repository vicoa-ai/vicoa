import type { LucideIcon } from 'lucide-react';

/**
 * App-wide toasts, the replacement for `window.alert()`.
 *
 * Call `toast.error("Couldn't pin session")` from anywhere: a component, a
 * hook, a plain async helper. `<Toaster>` (components/ui/toaster.tsx, mounted
 * once in the root layout) draws the queue. The queue lives in this module,
 * outside React, so a caller needs no provider or hook.
 */

export interface ToastOptions {
  /** A second, muted line: the reason it failed, or what to do next. */
  description?: string;
}

export interface NoticeOptions {
  icon: LucideIcon;
  description: string;
  /** Clicking it also closes the notice. */
  action: { label: string; onClick: () => void };
  /**
   * Called for the X only. Radix also closes a toast on Escape pressed anywhere
   * on the page, which doesn't answer the notice.
   */
  onClose?: () => void;
}

interface ToastBase {
  id: number;
  title: string;
  /** False while the toast plays its exit animation, just before it is dropped. */
  open: boolean;
}

export type NoticeItem = ToastBase & NoticeOptions & { kind: 'notice' };
export type ToastItem = (ToastBase & ToastOptions & { kind: 'error' | 'success' }) | NoticeItem;
export type ToastKind = ToastItem['kind'];

/** A burst of failures shows the newest few; older ones are dropped. Notices don't count. */
export const MAX_TOASTS = 3;
/** Longer than the exit animation, so the toast is gone from the screen before it unmounts. */
export const EXIT_MS = 200;

let toasts: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit(next: ToastItem[]): void {
  toasts = next;
  for (const listener of listeners) listener();
}

function show(item: ToastItem): number {
  // The same message again (a double-click, a retry that failed the same way)
  // replaces the one on screen instead of stacking a copy, and restarts its timer.
  const others = toasts.filter(
    (t) => !(t.kind === item.kind && t.title === item.title && t.description === item.description),
  );
  const all = [...others, item];
  const newest = new Set(all.filter((t) => t.kind !== 'notice').slice(-MAX_TOASTS));
  emit(all.filter((t) => t.kind === 'notice' || newest.has(t)));
  return item.id;
}

function dismiss(id: number): void {
  if (!toasts.some((t) => t.id === id && t.open)) return;
  emit(toasts.map((t) => (t.id === id ? { ...t, open: false } : t)));
  setTimeout(() => emit(toasts.filter((t) => t.id !== id)), EXIT_MS);
}

export const toast = {
  error: (title: string, options?: ToastOptions): number =>
    show({ id: nextId++, kind: 'error', title, description: options?.description, open: true }),
  success: (title: string, options?: ToastOptions): number =>
    show({ id: nextId++, kind: 'success', title, description: options?.description, open: true }),
  /** For something outside the page that the user has to fix. Stays until it is closed. */
  notice: (title: string, options: NoticeOptions): number =>
    show({ id: nextId++, kind: 'notice', title, ...options, open: true }),
  dismiss,
};

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToasts(): ToastItem[] {
  return toasts;
}
