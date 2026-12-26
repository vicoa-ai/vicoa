'use client';

import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { DEMO_MODELS, INITIAL_STATE, PRICE_TAG, SAY } from '../live-demo/demo-content';
import { demoReducer, noticeText, worktreeOf, type DemoAction, type DemoState } from '../live-demo/demo-state';
import { AgentMark, Composer, Transcript } from '../live-demo/parts';
import { Pane } from '../live-demo/side-panel';
import { useStory } from './use-story';

const SESSION = 'new-1';
const LINE = 13;

/** Claude Code has just fixed what Maya reported on the task. */
const OPENING: DemoAction[] = [
  { type: 'comment', id: 'HAB-21', text: `@Claude Code ${SAY.maya}`, from: 'maya' },
  { type: 'open-session', id: SESSION },
  { type: 'tick' },
  { type: 'tick' },
  { type: 'tick' },
  { type: 'open-tab', tab: 'changes' },
  { type: 'open-tab', tab: `file:${PRICE_TAG}` },
  { type: 'open-tab', tab: 'terminal:shop' },
  { type: 'open-tab', tab: 'changes' },
];
const opened = OPENING.reduce(demoReducer, INITIAL_STATE);
export const REVIEW_START: DemoState = { ...opened, notice: null, sessions: opened.sessions.filter((s) => s.id === SESSION) };

export const REVIEW_STORY: (DemoAction | null)[] = [
  { type: 'select', selection: { kind: 'line', path: PRICE_TAG, line: LINE } },
  { type: 'type', field: 'comment', text: SAY.saleEnds },
  { type: 'add-quote', quote: { text: "Text('${sale?.price ?? reward.price} points'),", source: 'price_tag.dart:11', comment: SAY.saleEnds } },
  { type: 'send', id: SESSION, text: '' },
  null,
  { type: 'open-tab', tab: `file:${PRICE_TAG}` },
  { type: 'open-tab', tab: 'terminal:shop' },
];

/** The chat, and next to it what the agent changed, the files, and a terminal. */
export function ReviewVisual() {
  const { state, dispatch, show } = useStory(REVIEW_START, REVIEW_STORY, 2300);
  const [session] = state.sessions;
  const worktree = worktreeOf(state, session);
  const asked = session.items.length > REVIEW_START.sessions[0].items.length;
  const composer = (
    <Composer
      label="Message Claude Code about the sale price"
      placeholder="Ask for a change"
      onSend={(text) => dispatch({ type: 'send', id: SESSION, text })}
      quotes={state.quotes}
      onRemoveQuote={(index) => dispatch({ type: 'remove-quote', index })}
      className="m-3 rounded-2xl p-3 text-[13px]"
      controls={<span className="flex items-center gap-1.5 text-muted-foreground"><AgentMark agent="claude" size={12} />{DEMO_MODELS.claude[0]}</span>}
    />
  );
  return (
    <div {...show} className="absolute inset-0">
      <div className="site-app absolute inset-x-[4%] bottom-0 top-[9%] flex overflow-hidden rounded-t-[1.25rem] bg-surface-canvas text-xs text-foreground shadow-[0_30px_80px_-20px_rgb(5_15_45/0.8)] @2xl:inset-x-[5%]">
        <div className="hidden w-[37%] shrink-0 flex-col border-r border-border @2xl:flex">
          <p className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-[13px]"><AgentMark agent={session.agent} /><span className="truncate">{session.title}</span></p>
          <Transcript
            session={session}
            onAnswer={() => undefined}
            onOpenFile={(path, changed) => dispatch({ type: 'open-tab', tab: changed ? `diff:${path}` : `file:${path}` })}
            className="px-4 py-3.5 text-[13px] leading-relaxed"
          />
          {composer}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="@container flex min-h-0 flex-1 flex-col bg-panel">
            <Pane worktree={worktree} state={state} dispatch={dispatch} pane={state.panel} fixed />
          </div>
          <div className="shrink-0 border-t border-border @2xl:hidden">
            {state.quotes.length > 0 && composer}
            {state.quotes.length === 0 && asked && (
              <p key={session.status} className="site-fade flex items-center gap-2.5 px-4 py-3 text-[13px]">
                <AgentMark agent={session.agent} />
                {session.status === 'working' ? <>Working<WorkingSpinner size={13} /></> : <span className="line-clamp-2">{noticeText(session)}</span>}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
