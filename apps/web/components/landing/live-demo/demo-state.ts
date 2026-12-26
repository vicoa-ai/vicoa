import type { SkyHourId } from '@/components/landing/sky';
import { SCRIPTED } from './demo-content';

/**
 * State of the landing page's live demo. The desktop window and the phone both
 * render this one state, which is why an answer given on either shows on both.
 */

export type AgentId = 'claude' | 'codex' | 'opencode' | 'gemini';
export type ProjectId = 'vicoa' | 'habit-rewards';
export type PersonId = 'nick' | 'maya';
/** Who can own a task and write on it. */
export type Principal = PersonId | AgentId;

export type ToolName = 'Read' | 'Edit' | 'Write' | 'Bash' | 'Grep';

export type DemoQuestion = {
  prompt: string;
  options: { label: string; description: string }[];
};

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };
export type DemoDiff = { path: string; isNew?: boolean; staged?: boolean; lines: DiffLine[] };
export type DemoPr = { number: number; title: string; state: 'open' | 'merged' };

/** Words picked from a reply or a file, with what you want to say about them. */
export type DemoQuote = { text: string; source?: string; comment?: string };

export type DemoItem =
  /** `from` is Nick when it is left out. */
  | { kind: 'user'; text: string; quotes?: DemoQuote[]; from?: PersonId }
  /** `**bold**`, `` `code` ``, `[[path]]` for a file, `@name`, and lines starting with `- `. */
  | { kind: 'text'; text: string }
  /** `diff` and `pr` reach the worktree when the step is played. */
  | { kind: 'tool'; name: ToolName; detail: string; plus?: number; minus?: number; diff?: DemoDiff; pr?: DemoPr }
  | { kind: 'worked'; label: string }
  | { kind: 'question'; question: DemoQuestion; answer: number | null };

export type SessionStatus = 'working' | 'needs-you' | 'unread' | 'idle';

export type DemoWorktree = {
  id: string;
  project: ProjectId;
  branch: string;
  /** Nick’s MacBook Pro when it is left out. */
  machine?: string;
  pr: DemoPr | null;
  diffs: DemoDiff[];
  commits: string[];
};

export type DemoSession = {
  id: string;
  title: string;
  agent: AgentId;
  worktree: string;
  status: SessionStatus;
  /** Shown at the right of the row once the session is idle. */
  time: string;
  items: DemoItem[];
  /** What the agent still has to do; one item is played per tick. */
  queue: DemoItem[];
  /** Played after the open question is answered. */
  afterAnswer: DemoItem[];
};

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done';
export type LabelId = 'feature' | 'bug' | 'improvement' | 'growth';

export type DemoEvent =
  | { kind: 'comment'; from: Principal; text: string; time: string; likes: PersonId[] }
  | { kind: 'activity'; from: Principal; text: string; time: string }
  | { kind: 'session'; sessionId: string };

export type DemoTask = {
  id: string;
  project: ProjectId;
  title: string;
  text: string;
  branch?: string;
  assignee: Principal | null;
  events: DemoEvent[];
  status: TaskStatus;
  priority: 1 | 2 | 3 | 4;
  labels: LabelId[];
  sessionId: string | null;
};

export type DemoAutomation = {
  id: string;
  project: ProjectId;
  title: string;
  branch?: string;
  schedule: string;
  next: string;
  agent: AgentId;
  prompt: string;
  enabled: boolean;
  runs: { id: string; when: string; running: boolean }[];
};

export type DemoView = 'chat' | 'tasks' | 'automations' | 'new';
/** `file:<path>` opens that file, `diff:<path>` what changed in it, `terminal:<name>` one with something running. */
export type PanelTab = 'changes' | 'tasks' | 'terminal' | `terminal:${string}` | `file:${string}` | `diff:${string}`;
export type PhoneScreen = 'lock' | 'sessions' | 'chat' | 'files' | 'changes' | 'tasks' | 'automations' | 'preview';

export type DemoPane = { tabs: PanelTab[]; active: PanelTab | null };
/** `below` is a second pane, under the first. */
export type DemoPanel = DemoPane & { open: boolean; below?: DemoPane };

/**
 * What is highlighted: words of a reply, or a line of a file. `byHand` when the
 * visitor picked it, and the comment field may take the keyboard.
 */
export type DemoSelection = { byHand?: boolean } & (
  | { kind: 'reply'; text: string; /** In the message box already, waiting for a comment. */ added?: boolean }
  | { kind: 'line'; path: string; line: number }
);

export type TypingField = 'message' | 'comment' | 'commit';

export type DemoState = {
  view: DemoView;
  panel: DemoPanel;
  /** The side panel of each worktree that isn't on screen. */
  panels: Partial<Record<string, DemoPanel>>;
  phone: PhoneScreen;
  activeId: string;
  worktrees: DemoWorktree[];
  sessions: DemoSession[];
  tasks: DemoTask[];
  automations: DemoAutomation[];
  automationId: string;
  /** The task whose page is open, instead of the board. */
  taskId: string | null;
  /** The list of who a task can go to is open. */
  assigning: boolean;
  /** Counts sessions and tasks made in the demo, for their ids. */
  created: number;
  /** The push notification on the phone. */
  notice: { sessionId: string; at: string } | null;
  /** What the phone's clock says, and the sky when it isn't the scene's own. */
  clock: string;
  hour: SkyHourId | null;
  selection: DemoSelection | null;
  /** Waiting in the message box of the active session. */
  quotes: DemoQuote[];
  /** What the tour is typing, and where. */
  typing: { field: TypingField; text: string } | null;
  /** The worktree whose pull request card is open. */
  prCard: string | null;
};

export type DemoScene = Partial<Pick<DemoState, 'view' | 'panel' | 'phone' | 'activeId' | 'automationId' | 'taskId' | 'clock'>> & {
  /** Sessions this scene needs finished before it starts. */
  settle?: string[];
  /** A session that has yet to ask its question. */
  asks?: string;
};

export type DemoAction =
  | { type: 'tick' }
  | { type: 'open-session'; id: string }
  | { type: 'open-view'; view: DemoView }
  /** One that is open already stays where it is. */
  | { type: 'open-tab'; tab: PanelTab; below?: boolean }
  /** Between a file and its diff, in the same tab. */
  | { type: 'toggle-diff'; path: string }
  | { type: 'close-tab'; tab: PanelTab }
  | { type: 'new-tab'; below?: boolean }
  | { type: 'toggle-panel' }
  | { type: 'open-phone'; screen: PhoneScreen }
  | { type: 'select'; selection: DemoSelection | null }
  /** `ask` keeps the words selected, for a comment on them. */
  | { type: 'add-quote'; quote: DemoQuote; ask?: boolean; byHand?: boolean }
  | { type: 'comment-quote'; comment: string }
  | { type: 'remove-quote'; index: number }
  | { type: 'answer'; id: string; option: number }
  | { type: 'send'; id: string; text: string; from?: PersonId }
  | { type: 'type'; field: TypingField; text: string }
  | { type: 'stop-typing' }
  | { type: 'stage'; worktree: string; path: string }
  | { type: 'commit'; worktree: string; message: string }
  | { type: 'pr-card'; worktree: string | null }
  | { type: 'start-session'; agent: AgentId; prompt: string; project: ProjectId }
  | { type: 'add-task'; title: string; status: TaskStatus }
  | { type: 'open-task'; id: string | null }
  | { type: 'pick-assignee'; open: boolean }
  /** A task given to an agent starts by itself. */
  | { type: 'assign'; id: string; to: Principal | null }
  /** One that mentions an agent puts it to work. */
  | { type: 'comment'; id: string; text: string; from?: PersonId }
  | { type: 'like'; id: string; event: number }
  | { type: 'open-automation'; id: string }
  | { type: 'toggle-automation'; id: string }
  | { type: 'run-automation'; id: string; when?: string }
  | { type: 'clock'; time: string; hour?: SkyHourId }
  | { type: 'dismiss-notice' }
  | { type: 'set-scene'; scene: DemoScene }
  | { type: 'reset'; state: DemoState };

export const AGENT_NAMES: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

export const AGENTS: AgentId[] = ['claude', 'codex', 'opencode', 'gemini'];

export const PEOPLE: Record<PersonId, { name: string; photo?: string }> = {
  nick: { name: 'Nick', photo: '/images/demo/nick.webp' },
  maya: { name: 'Maya', photo: '/images/demo/maya.webp' },
};

export const isAgent = (who: Principal): who is AgentId => who in AGENT_NAMES;
export const nameOf = (who: Principal) => (isAgent(who) ? AGENT_NAMES[who] : PEOPLE[who].name);

export const PROJECTS: Record<ProjectId, { name: string; folder: string; key: string; icon: string }> = {
  vicoa: { name: 'Vicoa', folder: 'vicoa', key: 'VIC', icon: '/images/demo/vicoa.webp' },
  'habit-rewards': { name: 'Habit Rewards', folder: 'habit-rewards', key: 'HAB', icon: '/images/demo/habit-rewards.webp' },
};
export const PROJECT_IDS: ProjectId[] = ['vicoa', 'habit-rewards'];

export const filePath = (tab: PanelTab) => (/^(file|diff):/.test(tab) ? tab.slice(5) : null);
export const isTerminal = (tab: PanelTab) => tab.startsWith('terminal');
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function worktreeOf(state: DemoState, session: DemoSession): DemoWorktree {
  return state.worktrees.find((w) => w.id === session.worktree) ?? state.worktrees[0];
}

export function openQuestion(session: DemoSession): Extract<DemoItem, { kind: 'question' }> | null {
  const last = session.items.at(-1);
  return last?.kind === 'question' && last.answer === null ? last : null;
}

/** What the last question in a session was answered with. */
export function answerTo(session: DemoSession): string | null {
  const asked = session.items.findLast((i) => i.kind === 'question');
  return asked?.answer == null ? null : asked.question.options[asked.answer].label;
}

/** Everyone who has written in a session. */
export function writersOf(session: DemoSession): PersonId[] {
  return [...new Set(session.items.flatMap((i) => (i.kind === 'user' ? [i.from ?? 'nick'] : [])))];
}

const lastText = (session: DemoSession) => session.items.findLast((i) => i.kind === 'text')?.text ?? '';

/** What a push says: the question, or the start of the reply, without its markup. */
export function noticeText(session: DemoSession): string {
  const text = (openQuestion(session)?.question.prompt ?? lastText(session))
    .replace(/\[\[([^\]]+)\]\]/g, (_, path: string) => baseName(path))
    .replace(/\*\*|`|^- /gm, '')
    .replace(/\n/g, ' ');
  return text.length > 100 ? `${text.slice(0, 99).trimEnd()}…` : text;
}

const minutes = (clock: string) => clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

export function agoLabel(at: string, now: string): string {
  const passed = minutes(now) - minutes(at);
  return passed >= 60 ? `${Math.floor(passed / 60)}h ago` : passed > 0 ? `${passed}m ago` : 'now';
}

function demoReply(agent: AgentId): DemoItem[] {
  return [
    { kind: 'tool', name: 'Read', detail: 'README.md' },
    {
      kind: 'text',
      text: `This window is a demo, so nothing was changed. In the app, ${AGENT_NAMES[agent]} would take that from here, on your own machine and in its own worktree.`,
    },
  ];
}

export function titleFromPrompt(prompt: string): string {
  const line = prompt.trim().split('\n')[0];
  return line.length > 42 ? `${line.slice(0, 41).trimEnd()}…` : line;
}

export function branchFromPrompt(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  return words.length > 0 ? words.join('-') : 'new-session';
}

const patchSession = (state: DemoState, id: string, patch: (session: DemoSession) => DemoSession): DemoState => ({
  ...state,
  sessions: state.sessions.map((s) => (s.id === id ? patch(s) : s)),
});

const patchWorktree = (state: DemoState, id: string, patch: (worktree: DemoWorktree) => DemoWorktree): DemoState => ({
  ...state,
  worktrees: state.worktrees.map((w) => (w.id === id ? patch(w) : w)),
});

const patchTask = (state: DemoState, id: string, patch: (task: DemoTask) => DemoTask): DemoState => ({
  ...state,
  tasks: state.tasks.map((t) => (t.id === id ? patch(t) : t)),
});

/** An edit replaces the file's earlier diff, as git would show it. */
function withDiff(diffs: DemoDiff[], diff: DemoDiff): DemoDiff[] {
  const at = diffs.findIndex((d) => d.path === diff.path);
  return at < 0 ? [...diffs, diff] : diffs.map((d, i) => (i === at ? { ...diff, staged: d.staged } : d));
}

/** Play the next item of one working session. */
function advance(state: DemoState, id: string): DemoState {
  const session = state.sessions.find((s) => s.id === id);
  if (session?.status !== 'working') return state;
  const [next, ...queue] = session.queue;
  if (!next) return patchSession(state, id, (s) => ({ ...s, status: 'unread', time: 'now' }));
  const status: SessionStatus = next.kind === 'question' ? 'needs-you' : queue.length === 0 ? 'unread' : 'working';
  const played = patchSession(state, id, (s) => ({ ...s, items: [...s.items, next], queue, status, time: 'now' }));
  if (next.kind !== 'tool' || (!next.diff && !next.pr)) return played;
  return patchWorktree(played, session.worktree, (w) => {
    const diffs = next.diff ? withDiff(w.diffs, next.diff) : w.diffs;
    if (!next.pr) return { ...w, diffs };
    // A pull request holds commits, so what was left is committed first.
    return { ...w, pr: next.pr, diffs: [], commits: diffs.length > 0 ? [next.pr.title, ...w.commits] : w.commits };
  });
}

const seen = (session: DemoSession): DemoSession => (session.status === 'unread' ? { ...session, status: 'idle' } : session);

type NewSession = { project: ProjectId; agent: AgentId; prompt: string; title: string; branch?: string; machine?: string; from?: PersonId };

function addSession(
  state: DemoState,
  { project, agent, prompt, title, branch = branchFromPrompt(title), machine, from }: NewSession,
): { state: DemoState; session: DemoSession } {
  const n = state.created + 1;
  const session: DemoSession = {
    id: `new-${n}`,
    title,
    agent,
    worktree: `new-worktree-${n}`,
    status: 'working',
    time: 'now',
    items: [{ kind: 'user', text: prompt, from }],
    queue: SCRIPTED[prompt] ?? demoReply(agent),
    afterAnswer: [],
  };
  const worktree: DemoWorktree = { id: session.worktree, project, branch, machine, pr: null, diffs: [], commits: [] };
  return {
    session,
    state: { ...state, created: n, sessions: [session, ...state.sessions], worktrees: [worktree, ...state.worktrees] },
  };
}

function startTask(state: DemoState, { id, project, title, branch }: DemoTask, agent: AgentId, prompt: string, from?: PersonId): DemoState {
  const added = addSession(state, { project, title, branch, agent, prompt, from });
  return patchTask(added.state, id, (t) => ({
    ...t,
    status: 'in_progress',
    assignee: agent,
    sessionId: added.session.id,
    events: [...t.events, { kind: 'session', sessionId: added.session.id }],
  }));
}

/** The agent says on the task what it did, and hands it over for review. */
const reported = (task: DemoTask, session: DemoSession): DemoTask => ({
  ...task,
  status: 'in_review',
  events: [
    ...task.events,
    { kind: 'comment', from: session.agent, text: lastText(session), time: 'now', likes: [] },
    { kind: 'activity', from: session.agent, text: 'moved this from In Progress to In Review', time: 'now' },
  ],
});

/** A message to a busy agent waits for its turn. */
const send = (state: DemoState, id: string, item: Extract<DemoItem, { kind: 'user' }>): DemoState =>
  patchSession(state, id, (s) => ({
    ...s,
    status: 'working',
    items: [...s.items, item],
    queue: [...s.queue, ...(SCRIPTED[item.text || (item.quotes?.[0]?.comment ?? '')] ?? demoReply(s.agent))],
  }));

const MENTION = /@(claude code|claude|codex|opencode|gemini)\b\s*/i;

export const AUTOMATION_MACHINE = 'Mac mini';

const PANEL_CLOSED: DemoPanel = { open: false, tabs: [], active: null };

const patchPane = (panel: DemoPanel, below: boolean, patch: (pane: DemoPane) => DemoPane): DemoPanel =>
  below && panel.below ? { ...panel, below: patch(panel.below) } : { ...panel, ...patch(panel) };
const isBelow = (panel: DemoPanel, tab: PanelTab) => panel.below?.tabs.includes(tab) ?? false;

const without = ({ tabs, active }: DemoPane, gone: (tab: PanelTab) => boolean): DemoPane => {
  const left = tabs.filter((t) => !gone(t));
  return { tabs: left, active: active !== null && gone(active) ? (left.at(-1) ?? null) : active };
};

/** Each worktree has a side panel of its own. One that was never open takes over what makes sense there. */
function movePanel(state: DemoState, from: DemoWorktree, to: DemoWorktree): Pick<DemoState, 'panel' | 'panels'> {
  const { panel, panels } = state;
  if (from.id === to.id) return { panel, panels };
  const fresh = without(panel, (t) => t.startsWith('terminal:') || (from.project !== to.project && filePath(t) !== null));
  return { panels: { ...panels, [from.id]: panel }, panel: panels[to.id] ?? { open: panel.open, ...fresh } };
}

export function demoReducer(state: DemoState, action: DemoAction): DemoState {
  switch (action.type) {
    case 'tick': {
      const working = state.sessions.filter((s) => s.status === 'working').map((s) => s.id);
      if (working.length === 0) return state;
      const next = working.reduce(advance, state);
      const stopped = next.sessions.filter((s) => working.includes(s.id) && s.status !== 'working');
      const finished = new Set(stopped.filter((s) => s.status === 'unread').map((s) => s.id));
      const news = stopped.find((s) => !(state.phone === 'chat' && s.id === state.activeId));
      return {
        ...next,
        sessions: next.sessions.map((s) => (s.id === state.activeId && state.view === 'chat' ? seen(s) : s)),
        notice: news ? { sessionId: news.id, at: state.clock } : state.notice,
        tasks: state.tasks.map((t) => {
          const done = t.status === 'in_progress' && stopped.find((s) => s.id === t.sessionId && s.status === 'unread');
          return done ? reported(t, done) : t;
        }),
        automations: state.automations.map((a) =>
          a.runs.some((r) => r.running && finished.has(r.id))
            ? { ...a, runs: a.runs.map((r) => (finished.has(r.id) ? { ...r, running: false } : r)) }
            : a,
        ),
      };
    }
    case 'open-session': {
      const from = state.sessions.find((s) => s.id === state.activeId);
      const to = state.sessions.find((s) => s.id === action.id);
      if (!from || !to) return state;
      return {
        ...patchSession(state, action.id, seen),
        view: 'chat',
        phone: 'chat',
        activeId: action.id,
        notice: state.notice?.sessionId === action.id ? null : state.notice,
        ...movePanel(state, worktreeOf(state, from), worktreeOf(state, to)),
        selection: null,
        quotes: to === from ? state.quotes : [],
      };
    }
    case 'open-view':
      return { ...state, view: action.view, taskId: null, assigning: false, selection: null };
    case 'open-tab': {
      const { tab, below = false } = action;
      const { panel } = state;
      const opened = patchPane(panel, isBelow(panel, tab) || (below && !panel.tabs.includes(tab)), ({ tabs }) => ({
        tabs: tabs.includes(tab) ? tabs : [...tabs, tab],
        active: tab,
      }));
      return { ...state, panel: { ...opened, open: true } };
    }
    case 'toggle-diff': {
      const { panel } = state;
      const file: PanelTab = `file:${action.path}`;
      const diff: PanelTab = `diff:${action.path}`;
      const [from, to] = [panel.active, panel.below?.active].includes(diff) ? [diff, file] : [file, diff];
      const switched = patchPane(panel, isBelow(panel, from), ({ tabs }) => ({
        tabs: tabs.filter((t) => t !== to).map((t) => (t === from ? to : t)),
        active: to,
      }));
      return { ...state, selection: null, panel: { ...switched, open: true } };
    }
    case 'close-tab': {
      const { below, ...top } = patchPane(state.panel, isBelow(state.panel, action.tab), (pane) => without(pane, (t) => t === action.tab));
      // The last tab takes its pane with it, unless it is the only one.
      if (!below || below.tabs.length === 0) return { ...state, panel: top };
      return { ...state, panel: top.tabs.length === 0 ? { open: top.open, ...below } : { ...top, below } };
    }
    case 'new-tab':
      return { ...state, panel: { ...patchPane(state.panel, action.below ?? false, ({ tabs }) => ({ tabs, active: null })), open: true } };
    case 'toggle-panel':
      return { ...state, panel: { ...state.panel, open: !state.panel.open } };
    case 'open-phone':
      return { ...state, phone: action.screen };
    case 'select':
      return { ...state, selection: action.selection };
    case 'add-quote': {
      const { quote, ask, byHand } = action;
      return {
        ...state,
        quotes: [...state.quotes, quote],
        selection: ask ? { kind: 'reply', text: quote.text, added: true, byHand } : null,
        typing: null,
      };
    }
    case 'comment-quote': {
      const comment = action.comment.trim();
      const quotes = comment ? state.quotes.map((q, i) => (i === state.quotes.length - 1 ? { ...q, comment } : q)) : state.quotes;
      return { ...state, quotes, selection: null, typing: null };
    }
    case 'remove-quote':
      return { ...state, quotes: state.quotes.filter((_, i) => i !== action.index), selection: null };
    case 'answer':
      return patchSession(state, action.id, (s) => {
        const question = openQuestion(s);
        if (!question?.question.options[action.option]) return s;
        return {
          ...s,
          status: 'working',
          items: [...s.items.slice(0, -1), { ...question, answer: action.option }],
          queue: s.afterAnswer.length > 0 ? s.afterAnswer : demoReply(s.agent),
          afterAnswer: [],
        };
      });
    case 'send': {
      const text = action.text.trim();
      if (action.from && action.from !== 'nick') return text ? send(state, action.id, { kind: 'user', text, from: action.from }) : state;
      const quotes = state.activeId === action.id ? state.quotes : [];
      if (!text && quotes.length === 0) return state;
      const item: DemoItem = quotes.length > 0 ? { kind: 'user', text, quotes } : { kind: 'user', text };
      return send({ ...state, typing: null, quotes: [], selection: null }, action.id, item);
    }
    case 'type':
      return { ...state, typing: { field: action.field, text: action.text } };
    case 'stop-typing':
      return state.typing ? { ...state, typing: null } : state;
    case 'stage':
      return patchWorktree(state, action.worktree, (w) => ({
        ...w,
        diffs: w.diffs.map((d) => (d.path === action.path ? { ...d, staged: !d.staged } : d)),
      }));
    case 'commit': {
      const message = action.message.trim();
      const worktree = state.worktrees.find((w) => w.id === action.worktree);
      if (!message || !worktree || worktree.diffs.length === 0) return state;
      const some = worktree.diffs.some((d) => d.staged);
      return patchWorktree({ ...state, typing: null, selection: null }, action.worktree, (w) => ({
        ...w,
        diffs: some ? w.diffs.filter((d) => !d.staged) : [],
        commits: [message, ...w.commits],
      }));
    }
    case 'pr-card':
      return state.prCard === action.worktree ? state : { ...state, prCard: action.worktree };
    case 'start-session': {
      const prompt = action.prompt.trim();
      if (!prompt) return state;
      const left = state.sessions.find((s) => s.id === state.activeId);
      const panels = left ? { ...state.panels, [left.worktree]: state.panel } : state.panels;
      const added = addSession(state, { project: action.project, agent: action.agent, prompt, title: titleFromPrompt(prompt) });
      return { ...added.state, activeId: added.session.id, view: 'chat', phone: 'chat', panel: PANEL_CLOSED, panels, quotes: [], selection: null };
    }
    case 'add-task': {
      const title = action.title.trim();
      if (!title) return state;
      const n = state.created + 1;
      const task: DemoTask = { id: `VIC-${60 + n}`, project: 'vicoa', title, text: '', status: action.status, priority: 2, labels: [], assignee: null, events: [], sessionId: null };
      return { ...state, created: n, tasks: [task, ...state.tasks] };
    }
    case 'open-task':
      return { ...state, view: 'tasks', taskId: action.id, assigning: false };
    case 'pick-assignee':
      return { ...state, assigning: action.open };
    case 'assign': {
      const task = state.tasks.find((t) => t.id === action.id);
      const { to } = action;
      if (!task || task.assignee === to) return { ...state, assigning: false };
      const noted = patchTask({ ...state, assigning: false }, task.id, (t) => ({
        ...t,
        assignee: to,
        events: [...t.events, { kind: 'activity', from: 'nick', text: to ? `assigned this to ${nameOf(to)}` : 'removed the assignee', time: 'now' }],
      }));
      return to && isAgent(to) && task.sessionId === null ? startTask(noted, task, to, task.title) : noted;
    }
    case 'comment': {
      const text = action.text.trim();
      const task = state.tasks.find((t) => t.id === action.id);
      if (!text || !task) return state;
      const from = action.from ?? 'nick';
      const noted = patchTask(state, task.id, (t) => ({ ...t, events: [...t.events, { kind: 'comment', from, text, time: 'now', likes: [] }] }));
      const mentioned = MENTION.exec(text)?.[1].toLowerCase();
      const agent = AGENTS.find((a) => mentioned?.startsWith(a));
      if (!agent) return noted;
      const prompt = text.replace(MENTION, '');
      return task.sessionId === null ? startTask(noted, task, agent, prompt, from) : send(noted, task.sessionId, { kind: 'user', text: prompt, from });
    }
    case 'like':
      return patchTask(state, action.id, (t) => ({
        ...t,
        events: t.events.map((e, i) =>
          i === action.event && e.kind === 'comment'
            ? { ...e, likes: e.likes.includes('nick') ? e.likes.filter((p) => p !== 'nick') : [...e.likes, 'nick'] }
            : e,
        ),
      }));
    case 'open-automation':
      return { ...state, view: 'automations', automationId: action.id };
    case 'toggle-automation':
      return {
        ...state,
        automations: state.automations.map((a) => (a.id === action.id ? { ...a, enabled: !a.enabled } : a)),
      };
    case 'run-automation': {
      const automation = state.automations.find((a) => a.id === action.id);
      if (!automation || automation.runs.some((r) => r.running)) return state;
      const added = addSession(state, { ...automation, machine: AUTOMATION_MACHINE });
      return {
        ...added.state,
        automations: state.automations.map((a) =>
          a.id === automation.id
            ? { ...a, runs: [{ id: added.session.id, when: action.when ?? 'Just now', running: true }, ...a.runs].slice(0, 5) }
            : a,
        ),
      };
    }
    case 'clock':
      return { ...state, clock: action.time, hour: action.hour ?? state.hour };
    case 'dismiss-notice':
      return state.notice ? { ...state, notice: null } : state;
    case 'set-scene': {
      const { settle = [], asks, ...open } = action.scene;
      const settled = settle.reduce((now, id) => {
        const steps = now.sessions.find((s) => s.id === id)?.queue.length ?? 0;
        return Array.from({ length: steps }).reduce<DemoState>((s) => advance(s, id), now);
      }, state);
      const asked = asks
        ? patchSession(settled, asks, (s) => ({ ...s, status: 'working', items: s.items.slice(0, -2), queue: s.items.slice(-2) }))
        : settled;
      const next = { ...asked, typing: null, selection: null, quotes: [], prCard: null, notice: null, ...open };
      return next.view === 'chat' ? patchSession(next, next.activeId, seen) : next;
    }
    case 'reset':
      return action.state;
  }
}
