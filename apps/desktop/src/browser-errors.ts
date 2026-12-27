export interface PageError {
  text: string;
  at: string;
  count: number;
}

const MAX_ERRORS = 50;
const MAX_TEXT = 1_500;

export class PageErrors {
  private readonly seen = new Map<string, PageError>();
  private readonly fresh = new Set<PageError>();

  get waiting(): number {
    return this.fresh.size;
  }

  add(message: string, source: string, line: number): void {
    const text = cleanMessage(message);
    if (text === '') return;
    const at = source === '' ? '' : `${source}:${line}`;
    const key = `${at}\n${text}`;
    const known = this.seen.get(key);
    if (known !== undefined) {
      known.count += 1;
      return;
    }
    if (this.seen.size >= MAX_ERRORS) return;
    const error = { text, at, count: 1 };
    this.seen.set(key, error);
    this.fresh.add(error);
  }

  take(): PageError[] {
    const taken = [...this.fresh];
    this.fresh.clear();
    return taken;
  }

  clear(): void {
    this.seen.clear();
    this.fresh.clear();
  }
}

/** The console hands over a format string as written: `%o\n\n%s\n` before what
 *  React reports. */
function cleanMessage(message: string): string {
  const text = message.replace(/^(?:%[osdifcO]\s*)+/, '').trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}
