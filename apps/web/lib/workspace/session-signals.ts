'use client';

/**
 * What the rest of the app tells an open workspace about sessions, without
 * either side importing the other. The sidebar and the session operations
 * live outside the workspace (the dashboard shell), and say what happened
 * here; the workspace listens while it is mounted. Nothing listens when the
 * workspace layout is off, which makes every call here a no-op then.
 */

type Listener<T> = (value: T) => void;

function channel<T>() {
  const listeners = new Set<Listener<T>>();
  return {
    emit(value: T): void {
      for (const listener of listeners) listener(value);
    },
    listen(listener: Listener<T>): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const opened = channel<string>();
const gone = channel<string>();

/**
 * The user asked for this session (a sidebar row, say). The page's URL is how
 * a workspace normally learns which chat to show, but clicking the session the
 * URL already names changes nothing there; this still brings its tab back.
 */
export function requestOpenSession(instanceId: string): void {
  opened.emit(instanceId);
}

export function onOpenSessionRequest(listener: Listener<string>): () => void {
  return opened.listen(listener);
}

/** The session was archived or deleted here: its tab closes. */
export function announceSessionGone(instanceId: string): void {
  gone.emit(instanceId);
}

export function onSessionGone(listener: Listener<string>): () => void {
  return gone.listen(listener);
}
