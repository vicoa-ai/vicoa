import { describe, expect, it } from 'vitest';
import { fileLines, PRICE_TAG, SAY } from '../live-demo/demo-content';
import { answerTo, demoReducer, openQuestion, worktreeOf, type DemoAction, type DemoState } from '../live-demo/demo-state';
import { PREVIEW_URL } from '../live-demo/preview-screen';
import { PHONE_START, PHONE_STORY } from './phone-visual';
import { REVIEW_START, REVIEW_STORY } from './review-visual';

const play = (start: DemoState, story: (DemoAction | null)[]) =>
  story.reduce((state, action) => demoReducer(action ? demoReducer(state, action) : state, { type: 'tick' }), start);
const said = (state: DemoState) => JSON.stringify(state.sessions);

describe('the review story', () => {
  const end = play(REVIEW_START, REVIEW_STORY);

  it('starts with the change made, and nothing else at work', () => {
    expect(REVIEW_START.sessions.map((s) => s.status)).toEqual(['idle']);
    expect(worktreeOf(REVIEW_START, REVIEW_START.sessions[0]).diffs.map((d) => d.path)).toEqual([PRICE_TAG]);
  });

  it('quotes the line it says it does', () => {
    const lines = fileLines(worktreeOf(REVIEW_START, REVIEW_START.sessions[0]), PRICE_TAG);
    const picked = REVIEW_STORY.find((a) => a?.type === 'select')?.selection;
    const quote = REVIEW_STORY.find((a) => a?.type === 'add-quote')?.quote;
    const at = picked?.kind === 'line' ? picked.line : -1;
    expect(lines[at].text.trim()).toBe(quote?.text);
    expect(quote?.source).toBe(`price_tag.dart:${lines.slice(0, at + 1).filter((l) => l.kind !== 'del').length}`);
  });

  it('gets the comment done', () => {
    expect(said(end)).toContain(SAY.saleEnds);
    expect(said(end)).not.toContain('This window is a demo');
    expect(fileLines(worktreeOf(end, end.sessions[0]), PRICE_TAG).some((l) => l.text.includes('endsAt'))).toBe(true);
  });
});

describe('the phone story', () => {
  const end = play(PHONE_START, PHONE_STORY);

  it('starts with every agent waiting, and answers them all', () => {
    expect(PHONE_START.sessions.every((s) => openQuestion(s) && answerTo(s) === null)).toBe(true);
    expect(end.sessions.map((s) => answerTo(s))).toEqual(['Start together', 'Allow once', 'Thu, Jan 15']);
    expect(end.sessions.some((s) => s.status === 'working')).toBe(false);
    expect(said(end)).not.toContain('This window is a demo');
  });

  it('is told where the page is before it opens it', () => {
    const opens = PHONE_STORY.findIndex((a) => a?.type === 'open-phone');
    expect(said(play(PHONE_START, PHONE_STORY.slice(0, opens)))).toContain(PREVIEW_URL);
  });
});
