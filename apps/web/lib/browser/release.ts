const MAX_LIVE = 4;
const MAX_HIDDEN_MS = 30 * 60_000;

export interface LivePage {
  id: string;
  hiddenAt: number | null;
}

export function nextToRelease(pages: readonly LivePage[], now: number, spared: ReadonlySet<string>): string | null {
  const hidden = pages
    .flatMap((page) => (page.hiddenAt === null || spared.has(page.id) ? [] : [{ id: page.id, at: page.hiddenAt }]))
    .sort((a, b) => a.at - b.at);
  const oldest = hidden[0];
  if (!oldest) return null;
  return pages.length > MAX_LIVE || now - oldest.at >= MAX_HIDDEN_MS ? oldest.id : null;
}
