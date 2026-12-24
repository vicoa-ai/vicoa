/** ACP agents may name a mode by its spec URL (`…/session-modes#plan`). */
export function planModeOf(modeIds: readonly string[] | undefined): string | null {
  return modeIds?.find((id) => id === 'plan' || id.endsWith('#plan')) ?? null;
}
