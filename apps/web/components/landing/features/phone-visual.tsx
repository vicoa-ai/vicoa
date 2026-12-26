'use client';

import Image from 'next/image';
import { cn } from '@/lib/utils';
import { INITIAL_STATE } from '../live-demo/demo-content';
import { AGENT_NAMES, answerTo, noticeText, type DemoAction, type DemoSession, type DemoState, type DemoWorktree, type SessionStatus } from '../live-demo/demo-state';
import { Phone } from '../live-demo/phone';
import { PREVIEW_URL } from '../live-demo/preview-screen';
import { useStory } from './use-story';

const waiting = { status: 'needs-you', time: 'now', queue: [] } satisfies Partial<DemoSession>;
const worktree = (id: string, project: DemoWorktree['project']): DemoWorktree => ({ id, project, branch: id, pr: null, diffs: [], commits: [] });

export const PHONE_START: DemoState = {
  ...INITIAL_STATE,
  phone: 'chat',
  clock: '6:42',
  activeId: 'couples',
  worktrees: [worktree('couples-page', 'habit-rewards'), worktree('wake-up', 'vicoa'), worktree('one-date-format', 'habit-rewards')],
  sessions: [
    {
      ...waiting,
      id: 'couples',
      title: 'A page for couples',
      agent: 'claude',
      worktree: 'couples-page',
      items: [
        { kind: 'user', text: 'Make a page for couples, and let me see it.' },
        { kind: 'tool', name: 'Write', detail: 'site/couples.html', plus: 64, minus: 0 },
        {
          kind: 'question',
          answer: null,
          question: {
            prompt: 'What should the main button say?',
            options: [
              { label: 'Start together', description: 'Says the page is for two' },
              { label: 'Try it free', description: 'Says there is nothing to pay' },
            ],
          },
        },
      ],
      afterAnswer: [
        { kind: 'tool', name: 'Edit', detail: 'site/couples.html', plus: 1, minus: 1 },
        { kind: 'text', text: `The page is up. Have a look:\n${PREVIEW_URL}` },
      ],
    },
    {
      ...waiting,
      id: 'wake',
      title: 'Reconnect after sleep',
      agent: 'codex',
      worktree: 'wake-up',
      items: [
        { kind: 'user', text: 'Reconnect when the laptop wakes up.' },
        { kind: 'text', text: 'It does now, and all 214 tests pass.' },
        {
          kind: 'question',
          answer: null,
          question: {
            prompt: 'Push the branch and open a pull request?',
            options: [
              { label: 'Allow once', description: 'git push, then gh pr create' },
              { label: 'Always allow', description: 'For the rest of this session' },
            ],
          },
        },
      ],
      afterAnswer: [
        { kind: 'tool', name: 'Bash', detail: 'gh pr create --fill' },
        { kind: 'text', text: 'Pull request **#409** is open, and its checks pass.' },
      ],
    },
    {
      ...waiting,
      id: 'dates',
      title: 'One date format',
      agent: 'opencode',
      worktree: 'one-date-format',
      items: [
        { kind: 'user', text: 'Dates look different on every screen.' },
        { kind: 'tool', name: 'Grep', detail: 'DateFormat(' },
        {
          kind: 'question',
          answer: null,
          question: {
            prompt: 'There are two formats in the app. Which one stays?',
            options: [
              { label: 'Thu, Jan 15', description: 'On 14 screens today' },
              { label: '2026-01-15', description: 'On 9 screens today' },
            ],
          },
        },
      ],
      afterAnswer: [
        { kind: 'tool', name: 'Edit', detail: 'lib/dates.dart', plus: 6, minus: 11 },
        { kind: 'text', text: 'Every screen uses it now, and all 98 tests pass.' },
      ],
    },
  ],
};

export const PHONE_STORY: (DemoAction | null)[] = [
  { type: 'answer', id: 'couples', option: 0 },
  null,
  { type: 'open-phone', screen: 'preview' },
  null,
  { type: 'open-session', id: 'wake' },
  { type: 'answer', id: 'wake', option: 0 },
  null,
  { type: 'open-session', id: 'dates' },
  { type: 'answer', id: 'dates', option: 0 },
  null,
  null,
];

const SAYS: Record<SessionStatus, string> = { 'needs-you': 'needs your input', working: 'is working', unread: 'is done', idle: 'is done' };

/** Three agents ask at once, and the phone answers whichever is picked. */
export function PhoneVisual() {
  const { state, dispatch, show } = useStory(PHONE_START, PHONE_STORY, 2400);
  return (
    <div {...show} className="absolute inset-0">
      <Phone
        run={0}
        label="Three agents, answered from the phone"
        state={state}
        dispatch={dispatch}
        className="absolute left-1/2 top-[7%] -translate-x-1/2 [--crop:380px] [--fit:0.76] sm:[--crop:270px] @2xl:left-auto @2xl:right-[7%] @2xl:translate-x-0 @2xl:[--crop:306px] @2xl:[--fit:0.82]"
      />
      <div className="absolute left-[6%] top-1/2 hidden w-[41%] -translate-y-1/2 space-y-3.5 @2xl:block">
        {state.sessions.map((session) => {
          const open = session.id === state.activeId;
          return (
            <button
              key={session.id}
              type="button"
              aria-pressed={open}
              onClick={() => dispatch({ type: 'open-session', id: session.id })}
              className={cn(
                'flex w-full cursor-pointer items-center gap-3 rounded-[1.4rem] border p-3.5 text-left text-[13px] leading-[1.4] backdrop-blur-md transition-[background-color,border-color,color,box-shadow] duration-500',
                open
                  ? 'border-white bg-white text-slate-950 shadow-[0_18px_40px_-12px_rgb(5_10_40/0.7)]'
                  : 'border-white/20 bg-[#0d1036]/40 text-white hover:bg-[#0d1036]/60',
              )}
            >
              <Image src="/images/demo/vicoa.webp" alt="" width={36} height={36} className="shrink-0 rounded-[9px]" />
              <span className="min-w-0 flex-1">
                <span key={session.status} className="site-fade block truncate font-semibold">{AGENT_NAMES[session.agent]} {SAYS[session.status]}</span>
                <span className="line-clamp-2 min-h-[2.8em] opacity-80">{session.status === 'working' ? `You answered: ${answerTo(session)}` : noticeText(session)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
