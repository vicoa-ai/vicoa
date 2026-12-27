import { QUOTED, SAY } from './demo-content';
import { after, press, QUIET, SCENES, typed, type Scene } from './scenes';

/** Each `to` is looked up inside the phone; the desktop window uses some of the same names. */
const TOLD_ON_THE_PHONE: Record<string, Pick<Scene, 'ms' | 'steps'> & Partial<Scene>> = {
  orchestrate: {
    ms: 10500,
    steps: [
      press(1300, 'session:reconnect', { type: 'open-session', id: 'reconnect' }),
      press(3200, 'back', { type: 'open-phone', screen: 'sessions' }),
      press(4500, 'session:freeze', { type: 'open-session', id: 'freeze' }),
      press(6500, 'phone:submit', { type: 'answer', id: 'freeze', option: 0 }),
    ],
  },
  review: {
    caption: 'Quote part of a reply, say what to fix, and read the new diff.',
    open: { settle: QUIET, view: 'chat', phone: 'chat', activeId: 'quote' },
    ms: 11800,
    steps: [
      press(1500, `say:${QUOTED}`, { type: 'select', selection: { kind: 'reply', text: QUOTED } }),
      { at: 2400, action: { type: 'add-quote', quote: { text: QUOTED } } },
      typed(3000, 'message', SAY.quote),
      press(after(3000, SAY.quote), 'send', { type: 'send', id: 'quote', text: SAY.quote }),
      press(8600, 'changes', { type: 'open-phone', screen: 'changes' }),
    ],
  },
  git: {
    caption: 'See what changed, then have the agent open the pull request and merge it.',
    open: { settle: QUIET, view: 'chat', phone: 'changes', activeId: 'quote' },
    ms: 12500,
    steps: [
      press(2200, 'close', { type: 'open-phone', screen: 'chat' }),
      typed(2800, 'message', SAY.openPr),
      press(after(2800, SAY.openPr), 'send', { type: 'send', id: 'quote', text: SAY.openPr }),
      typed(8000, 'message', SAY.merge),
      press(after(8000, SAY.merge), 'send', { type: 'send', id: 'quote', text: SAY.merge }),
    ],
  },
  tasks: {
    ms: 11500,
    steps: [
      press(1800, 'start:VIC-55', { type: 'assign', id: 'VIC-55', to: 'claude' }),
      press(3800, 'open:new-1', { type: 'open-session', id: 'new-1' }),
      press(8200, 'back', { type: 'open-phone', screen: 'tasks' }),
    ],
  },
  team: {
    ms: 13500,
    steps: [
      { at: 1000, action: { type: 'comment', id: 'HAB-21', from: 'maya', text: `@Claude Code ${SAY.maya}` } },
      press(2800, 'open:new-1', { type: 'open-session', id: 'new-1' }),
      typed(5200, 'message', SAY.saleEnds),
      press(after(5200, SAY.saleEnds), 'send', { type: 'send', id: 'new-1', text: SAY.saleEnds }),
      { at: 9000, action: { type: 'send', id: 'new-1', from: 'maya', text: SAY.countdown } },
    ],
  },
  steer: {
    ms: 11500,
    steps: [
      press(3600, 'phone:notice', { type: 'open-session', id: 'freeze' }),
      press(6000, 'phone:submit', { type: 'answer', id: 'freeze', option: 0 }),
    ],
  },
  autopilot: {
    ms: 11500,
    steps: [
      { at: 900, action: { type: 'clock', time: '2:00' } },
      { at: 1000, action: { type: 'run-automation', id: 'growth', when: 'Today, 2:00 AM' } },
      { at: 3200, action: { type: 'clock', time: '2:04' } },
      { at: 6700, action: { type: 'clock', time: '7:30', hour: 'dawn' } },
      press(8200, 'phone:notice', { type: 'open-session', id: 'new-1' }),
    ],
  },
};

export const PHONE_SCENES: Scene[] = SCENES.map((scene) => ({ ...scene, ...TOLD_ON_THE_PHONE[scene.id] }));
