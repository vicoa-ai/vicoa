const hintKey = (instanceId: string) => `vicoa.session.${instanceId}.hasPrompt`;

/**
 * Tell the chat page whether a first message is on its way, so it shows the
 * "Starting your session" loader instead of the idle "Session ready" state.
 */
export function markSessionHasPrompt(instanceId: string, hasPrompt: boolean): void {
  try {
    if (instanceId) sessionStorage.setItem(hintKey(instanceId), hasPrompt ? '1' : '0');
  } catch {
    // No storage: the chat shows its idle state until the message arrives.
  }
}
