/**
 * How much room the workspace has, from the window's width. Below the narrow
 * line its groups fold into one strip and the side panel opens over the chat
 * (the width the session page's panel has always turned into a sheet at);
 * below the phone line a strip shows just the tab in view and a count of the
 * others.
 */

export type WorkspaceWidth = 'wide' | 'narrow' | 'phone';

export const NARROW_WIDTH_PX = 900;
export const PHONE_WIDTH_PX = 640;

export function workspaceWidth(windowWidth: number): WorkspaceWidth {
  if (windowWidth < PHONE_WIDTH_PX) return 'phone';
  if (windowWidth < NARROW_WIDTH_PX) return 'narrow';
  return 'wide';
}
