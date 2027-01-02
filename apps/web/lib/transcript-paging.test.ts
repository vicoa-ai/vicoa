import { describe, expect, test } from 'vitest';
import type { AgentInstanceDetail, MessageResponse } from '@/lib/backend-api';
import { MessageStore } from '@/lib/message-store';
import {
  FIRST_ITEM_INDEX_BASE,
  findStatus,
  pickPrependAnchor,
  searchEarlierStep,
  shiftFirstItemIndex,
  shouldLoadOlderPage,
  transcriptHeaderMode,
  type OlderPageState,
  type OlderPageTrigger,
} from './transcript-paging';

const PAGE = 200;

function row(n: number, content = `Step ${n}`): MessageResponse {
  return {
    id: `m${String(n).padStart(5, '0')}`,
    content,
    sender_type: 'agent',
    created_at: new Date(Date.UTC(2027, 0, 2, 0, 0, n)).toISOString(),
    requires_user_input: false,
  };
}

function detail(messages: MessageResponse[]): AgentInstanceDetail {
  return {
    id: 'inst',
    agent_type_id: 'at-1',
    agent_type_name: 'OpenCode',
    name: null,
    status: 'AWAITING_INPUT',
    started_at: '2027-01-02T00:00:00Z',
    ended_at: null,
    git_diff: null,
    messages,
    last_read_message_id: null,
  };
}

/**
 * A session of `total` rows opened in the chat view: the newest page in the
 * store, and the chat view's older-page request against a fake server.
 */
function openSession(total: number, contentOf: (n: number) => string = (n) => `Step ${n}`) {
  const rows = Array.from({ length: total }, (_, i) => row(i + 1, contentOf(i + 1)));
  const store = new MessageStore();
  const tail = rows.slice(-PAGE);
  store.hydrateFromDetail('inst', detail(tail), { hasOlder: tail.length >= PAGE });
  let requests = 0;
  const loadOlderPage = () => {
    const entry = store.getSnapshot('inst');
    const oldest = entry?.messages[0];
    if (!entry?.hasOlder || !oldest) return;
    requests += 1;
    const index = rows.findIndex((r) => r.id === oldest.id);
    const page = rows.slice(Math.max(0, index - PAGE), index);
    store.prependOlder('inst', oldest.id, page, page.length >= PAGE);
  };
  return {
    store,
    loadOlderPage,
    hasOlder: () => store.getSnapshot('inst')?.hasOlder ?? false,
    loaded: () => store.getSnapshot('inst')?.messages ?? [],
    requests: () => requests,
  };
}

/** What main asked before this change: a page only when Virtuoso reports reaching the top. */
function mainRule(trigger: OlderPageTrigger, state: OlderPageState): boolean {
  return trigger.kind === 'reached-top' && state.viewReady && state.atTop && state.hasOlder && !state.loading;
}

/**
 * The person scrolls to the top and stays there: Virtuoso reports reaching the
 * top once, then each page lands and settles with the list still at the top.
 */
function stayAtTop(total: number, rule: typeof shouldLoadOlderPage) {
  const session = openSession(total);
  const state = (): OlderPageState => ({ viewReady: true, atTop: true, hasOlder: session.hasOlder(), loading: false });
  let trigger: OlderPageTrigger = { kind: 'reached-top' };
  for (let guard = 0; guard < 50 && rule(trigger, state()); guard++) {
    session.loadOlderPage();
    trigger = { kind: 'page-settled', page: 'loaded' };
  }
  return session;
}

describe('shouldLoadOlderPage', () => {
  test('staying at the top keeps loading pages until the start of the session', () => {
    const session = stayAtTop(720, shouldLoadOlderPage);
    expect(session.requests()).toBe(3);
    expect(session.loaded()).toHaveLength(720);
    expect(session.hasOlder()).toBe(false);
  });

  test("main's rule loads one page and stops while the person is still at the top", () => {
    const session = stayAtTop(720, mainRule);
    expect(session.requests()).toBe(1);
    expect(session.loaded()).toHaveLength(400);
    expect(session.hasOlder()).toBe(true);
  });

  test.each([200, 400])(
    'a session of exactly %i rows ends on one empty page and stops',
    (total) => {
      const session = stayAtTop(total, shouldLoadOlderPage);
      // Every full page looks like there is more, so the last request comes back empty.
      expect(session.requests()).toBe(total / PAGE);
      expect(session.loaded()).toHaveLength(total);
      expect(session.hasOlder()).toBe(false);
    },
  );

  const ready: OlderPageState = { viewReady: true, atTop: true, hasOlder: true, loading: false };
  const settled: OlderPageTrigger = { kind: 'page-settled', page: 'loaded' };

  test('after a page settles at the top with older messages left, it loads again', () => {
    expect(shouldLoadOlderPage(settled, ready)).toBe(true);
  });

  test('stops at the start', () => {
    expect(shouldLoadOlderPage(settled, { ...ready, hasOlder: false })).toBe(false);
    expect(shouldLoadOlderPage({ kind: 'reached-top' }, { ...ready, hasOlder: false })).toBe(false);
  });

  test('not while a page is loading', () => {
    expect(shouldLoadOlderPage(settled, { ...ready, loading: true })).toBe(false);
    expect(shouldLoadOlderPage({ kind: 'reached-top' }, { ...ready, loading: true })).toBe(false);
  });

  test('not once the person has left the top', () => {
    expect(shouldLoadOlderPage(settled, { ...ready, atTop: false })).toBe(false);
  });

  test('not on first paint, while Virtuoso parks at the top to measure', () => {
    expect(shouldLoadOlderPage({ kind: 'reached-top' }, { ...ready, viewReady: false })).toBe(false);
    expect(shouldLoadOlderPage(settled, { ...ready, viewReady: false })).toBe(false);
  });

  test('a failed or skipped page does not ask again by itself', () => {
    expect(shouldLoadOlderPage({ kind: 'page-settled', page: 'failed' }, ready)).toBe(false);
    expect(shouldLoadOlderPage({ kind: 'page-settled', page: 'skipped' }, ready)).toBe(false);
    // Reaching the top again still does.
    expect(shouldLoadOlderPage({ kind: 'reached-top' }, ready)).toBe(true);
  });
});

describe('shiftFirstItemIndex', () => {
  const base = FIRST_ITEM_INDEX_BASE;

  test('lowers the index by the rows a page adds above the old first row', () => {
    expect(shiftFirstItemIndex(['a', 'b', 'c'], base, ['x', 'y', 'a', 'b', 'c'])).toBe(base - 2);
  });

  test('skips keys a prepend changed at the top', () => {
    // The date separator is keyed by its first message, which is now older.
    const prev = ['sep-d1-a', 'a', 'b'];
    const next = ['sep-d0-w', 'w', 'sep-d1-y', 'y', 'a', 'b'];
    expect(shiftFirstItemIndex(prev, base, next)).toBe(base - 3);
  });

  test('keeps the index for rows added or changed below the top', () => {
    expect(shiftFirstItemIndex(['a', 'b'], base, ['a', 'b', 'c'])).toBe(base);
    expect(shiftFirstItemIndex(['a', 'b', 'c'], base, ['a', 'x', 'b', 'c'])).toBe(base);
  });

  test('raises it when rows above the old first row went away', () => {
    expect(shiftFirstItemIndex(['a', 'b', 'c', 'd'], base, ['c', 'd'])).toBe(base + 2);
  });

  test('keeps it for an unrelated list and for empty ones', () => {
    expect(shiftFirstItemIndex(['a', 'b'], base, ['x', 'y'])).toBe(base);
    expect(shiftFirstItemIndex([], base, ['x'])).toBe(base);
    expect(shiftFirstItemIndex(['a'], base, [])).toBe(base);
  });

  test('accumulates over pages', () => {
    let keys = ['p2', 'p3'];
    let index = base;
    for (const page of [['p0', 'p1'], ['n2', 'n1']]) {
      const next = [...page, ...keys];
      index = shiftFirstItemIndex(keys, index, next);
      keys = next;
    }
    expect(index).toBe(base - 4);
  });
});

describe('pickPrependAnchor', () => {
  const F = FIRST_ITEM_INDEX_BASE;
  const rows = [
    { itemIndex: F, top: -300, bottom: -260 },
    { itemIndex: F + 1, top: -260, bottom: -40 },
    { itemIndex: F + 2, top: -40, bottom: 120 },
    { itemIndex: F + 3, top: 120, bottom: 400 },
  ];

  test('the first row reaching into the view', () => {
    expect(pickPrependAnchor(rows, 0, F)?.itemIndex).toBe(F + 2);
  });

  test("never the list's first row, even at the very top", () => {
    const atTop = rows.map((r) => ({ ...r, top: r.top + 300, bottom: r.bottom + 300 }));
    expect(pickPrependAnchor(atTop, 0, F)?.itemIndex).toBe(F + 1);
  });

  test('none when no row reaches into the view', () => {
    expect(pickPrependAnchor(rows, 500, F)).toBeNull();
    expect(pickPrependAnchor([], 0, F)).toBeNull();
  });
});

describe('transcriptHeaderMode', () => {
  test('a spinner only while a page is loading', () => {
    expect(transcriptHeaderMode({ hasOlder: true, loading: true })).toBe('spinner');
    expect(transcriptHeaderMode({ hasOlder: true, loading: false })).toBe('spacer');
    expect(transcriptHeaderMode({ hasOlder: false, loading: false })).toBe('spacer');
  });
});

describe('find over a partly loaded session', () => {
  const MARKER = 'zebra-marker';

  /** Runs "search earlier" the way the chat view does, matching on the loaded rows. */
  function searchEarlier(session: ReturnType<typeof openSession>, needle: string) {
    const matchCount = () => session.loaded().filter((m) => m.content.includes(needle)).length;
    for (let guard = 0; guard < 50; guard++) {
      const step = searchEarlierStep({ matchCount: matchCount(), hasOlder: session.hasOlder(), loading: false });
      if (step === 'load') {
        session.loadOlderPage();
        continue;
      }
      return { step, matchCount: matchCount() };
    }
    throw new Error('search earlier did not stop');
  }

  test('a miss in the loaded rows with older ones left is not "No results"', () => {
    expect(findStatus({ query: MARKER, matchCount: 0, hasOlder: true, searchingEarlier: false })).toBe('loaded-only');
    expect(findStatus({ query: MARKER, matchCount: 0, hasOlder: true, searchingEarlier: true })).toBe('searching');
  });

  test('searching earlier loads pages until the match, then shows the count', () => {
    const session = openSession(720, (n) => (n === 37 ? `Step 37, remember ${MARKER}` : `Step ${n}`));
    const result = searchEarlier(session, MARKER);
    expect(result).toEqual({ step: 'found', matchCount: 1 });
    expect(session.requests()).toBe(3);
    expect(findStatus({ query: MARKER, matchCount: 1, hasOlder: session.hasOlder(), searchingEarlier: false })).toBe(
      'matches',
    );
  });

  test('stops at the first page that has a match', () => {
    const session = openSession(720, (n) => (n === 500 ? `Step 500, ${MARKER}` : `Step ${n}`));
    expect(searchEarlier(session, MARKER)).toEqual({ step: 'found', matchCount: 1 });
    expect(session.requests()).toBe(1);
    expect(session.hasOlder()).toBe(true);
  });

  test('a word nowhere in the session ends at the start with "No results"', () => {
    const session = openSession(720);
    expect(searchEarlier(session, MARKER)).toEqual({ step: 'at-start', matchCount: 0 });
    expect(session.loaded()).toHaveLength(720);
    expect(findStatus({ query: MARKER, matchCount: 0, hasOlder: session.hasOlder(), searchingEarlier: false })).toBe(
      'no-results',
    );
  });

  test('with everything loaded, a miss is "No results" as before', () => {
    const session = openSession(120);
    expect(session.hasOlder()).toBe(false);
    expect(findStatus({ query: MARKER, matchCount: 0, hasOlder: false, searchingEarlier: false })).toBe('no-results');
    expect(searchEarlier(session, MARKER).step).toBe('at-start');
    expect(session.requests()).toBe(0);
  });

  test('waits while a page is already loading', () => {
    expect(searchEarlierStep({ matchCount: 0, hasOlder: true, loading: true })).toBe('wait');
  });

  test('an empty query says nothing', () => {
    expect(findStatus({ query: '  ', matchCount: 0, hasOlder: true, searchingEarlier: false })).toBe('idle');
  });
});
