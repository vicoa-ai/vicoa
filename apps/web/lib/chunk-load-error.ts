/**
 * Errors thrown when a script or stylesheet chunk can't be fetched. The usual
 * cause is a tab still open on the previous build after a deploy: the old
 * chunk files are gone, so rendering again (an error boundary's `reset()`)
 * asks for the same file and fails again. Only a full page load, whose new
 * HTML names the new chunks, recovers.
 */
const CHUNK_LOAD_MESSAGE_PREFIXES = [
  // webpack's chunk loader: "Loading chunk 549 failed.\n(missing: <url>)"
  'Loading chunk ',
  // mini-css-extract-plugin: "Loading CSS chunk 12 failed.\n(<url>)"
  'Loading CSS chunk ',
  // A native `import()` whose module couldn't be fetched: Chromium's and
  // WebKit's wording.
  'Failed to fetch dynamically imported module',
  'Importing a module script failed',
];

export function isChunkLoadError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === 'ChunkLoadError') return true;
  if (typeof message !== 'string') return false;
  return CHUNK_LOAD_MESSAGE_PREFIXES.some((prefix) => message.startsWith(prefix));
}

/**
 * What an error screen's Reload button does: a full page load for a chunk that
 * failed to load, `reset()` for anything else. Only on a click: reloading
 * automatically would loop for someone offline.
 */
export function retryAfterError(
  error: unknown,
  reset: () => void,
  reload: () => void = () => window.location.reload(),
): void {
  if (isChunkLoadError(error)) {
    reload();
  } else {
    reset();
  }
}
