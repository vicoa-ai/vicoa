import { SCRIPTED } from './demo-content';

/**
 * State of the landing page's live demo. The desktop window and the phone both
 * render this one state, which is why an answer given on either shows on both.
 */

export type AgentId = 'claude' | 'codex' | 'opencode' | 'gemini';
export type ProjectId = 'vicoa' | 'habit-rewards';

export type ToolName = 'Read' | 'Edit' | 'Write' | 'Bash' | 'Grep';

export type DemoQuestion = {
  prompt: string;
  options: { label: string; description: string }[];
};

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };
export type DemoDiff = { path: string; isNew?: boolean; staged?: boolean; lines: DiffLine[] };
export type DemoPr = { number: number; title: string; state: 'open' | 'merged' };

/** Words picked from a reply or a diff, with what you want to say about them. */
export type DemoQuote = { text: string; comment?: string };

export type DemoItem =
  | { kind: 'user'; text: string; quote?: DemoQuote }
  /** `**bold**`, `` `code` ``, `[[path]]` for a file, and lines starting with `- `. */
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

export type DemoTask = {
  id: string;
  project: ProjectId;
  title: string;
  status: TaskStatus;
  priority: 1 | 2 | 3 | 4;
  labels: LabelId[];
  sessionId: string | null;
};

export type DemoAutomation = {
  id: string;
  project: ProjectId;
  title: string;
  schedule: string;
  next: string;
  agent: AgentId;
  prompt: string;
  enabled: boolean;
  runs: { id: string; when: string; running: boolean }[];
};

export type DemoView = 'chat' | 'tasks' | 'automations' | 'new';
/** `file:<path>` opens that file. */
export type PanelTab = 'changes' | 'terminal' | `file:${string}`;
export type PhoneScreen = 'sessions' | 'chat' | 'files' | 'changes' | 'tasks' | 'automations';

export type DemoPanel = { open: boolean; tabs: PanelTab[]; active: PanelTab | null };

/** What is highlighted: a line of a reply, or a line of a diff. */
export type DemoSelection = { kind: 'reply'; text: string } | { kind: 'line'; path: string; line: number };

export type TypingField = 'message' | 'comment' | 'commit';

export type DemoState = {
  view: DemoView;
  panel: DemoPanel;
  phone: PhoneScreen;
  activeId: string;
  worktrees: DemoWorktree[];
  sessions: DemoSession[];
  tasks: DemoTask[];
  automations: DemoAutomation[];
  automationId: string;
  /** Counts sessions and tasks made in the demo, for their ids. */
  created: number;
  /** The push notification on the phone. */
  notice: { sessionId: string; reason: 'input' | 'done' } | null;
  selection: DemoSelection | null;
  /** Waiting in the message box of the active session. */
  quote: DemoQuote | null;
  /** What the tour is typing, and where. */
  typing: { field: TypingField; text: string } | null;
  /** The worktree whose pull request card is open. */
  prCard: string | null;
};

export type DemoScene = Partial<Pick<DemoState, 'view' | 'panel' | 'phone' | 'activeId' | 'automationId'>> & {
  /** Sessions this scene needs finished before it starts. */
  settle?: string[];
};

export type DemoAction =
  | { type: 'tick' }
  | { type: 'open-session'; id: string }
  | { type: 'open-view'; view: DemoView }
  | { type: 'open-tab'; tab: PanelTab }
  | { type: 'close-tab'; tab: PanelTab }
  | { type: 'new-tab' }
  | { type: 'toggle-panel' }
  | { type: 'open-phone'; screen: PhoneScreen }
  | { type: 'select'; selection: DemoSelection | null }
  | { type: 'quote'; quote: DemoQuote | null }
  | { type: 'answer'; id: string; option: number }
  | { type: 'send'; id: string; text: string }
  | { type: 'type'; field: TypingField; text: string }
  | { type: 'stop-typing' }
  | { type: 'stage'; worktree: string; path: string }
  | { type: 'commit'; worktree: string; message: string }
  | { type: 'pr-card'; worktree: string | null }
  | { type: 'start-session'; agent: AgentId; prompt: string; project: ProjectId }
  | { type: 'add-task'; title: string; status: TaskStatus }
  | { type: 'start-task'; id: string; agent: AgentId }
  | { type: 'open-automation'; id: string }
  | { type: 'toggle-automation'; id: string }
  | { type: 'run-automation'; id: string }
  | { type: 'dismiss-notice' }
  | { type: 'set-scene'; scene: DemoScene }
  | { type: 'reset'; state: DemoState };

export const AGENT_NAMES: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

export const PROJECTS: Record<ProjectId, { name: string; folder: string; key: string; icon: string }> = {
  vicoa: { name: 'Vicoa', folder: 'vicoa', key: 'VIC', icon: '/images/demo/vicoa.webp' },
  'habit-rewards': { name: 'Habit Rewards', folder: 'habit-rewards', key: 'HAB', icon: '/images/demo/habit-rewards.webp' },
};
export const PROJECT_IDS: ProjectId[] = ['vicoa', 'habit-rewards'];

export const filePath = (tab: PanelTab) => (tab.startsWith('file:') ? tab.slice(5) : null);
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function worktreeOf(state: DemoState, session: DemoSession): DemoWorktree {
  return state.worktrees.find((w) => w.id === session.worktree) ?? state.worktrees[0];
}

export function openQuestion(session: DemoSession): Extract<DemoItem, { kind: 'question' }> | null {
  const last = session.items.at(-1);
  return last?.kind === 'question' && last.answer === null ? last : null;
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
  return patchWorktree(played, session.worktree, (w) => ({
    ...w,
    diffs: next.diff ? withDiff(w.diffs, next.diff) : w.diffs,
    pr: next.pr ?? w.pr,
  }));
}

const seen = (session: DemoSession): DemoSession => (session.status === 'unread' ? { ...session, status: 'idle' } : session);

function addSession(
  state: DemoState,
  { project, agent, prompt, title }: { project: ProjectId; agent: AgentId; prompt: string; title: string },
): { state: DemoState; session: DemoSession } {
  const n = state.created + 1;
  const session: DemoSession = {
    id: `new-${n}`,
    title,
    agent,
    worktree: `new-worktree-${n}`,
    status: 'working',
    time: 'now',
    items: [{ kind: 'user', text: prompt }],
    queue: demoReply(agent),
    afterAnswer: [],
  };
  const worktree: DemoWorktree = { id: session.worktree, project, branch: branchFromPrompt(title), pr: null, diffs: [], commits: [] };
  return {
    session,
    state: { ...state, created: n, sessions: [session, ...state.sessions], worktrees: [worktree, ...state.worktrees] },
  };
}

const PANEL_CLOSED: DemoPanel = { open: false, tabs: [], active: null };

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
        notice: news ? { sessionId: news.id, reason: news.status === 'needs-you' ? 'input' : 'done' } : state.notice,
        tasks: state.tasks.map((t) =>
          t.status === 'in_progress' && t.sessionId !== null && finished.has(t.sessionId) ? { ...t, status: 'in_review' } : t,
        ),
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
      if (!to) return state;
      const sameProject = from && worktreeOf(state, from).project === worktreeOf(state, to).project;
      const tabs = sameProject ? state.panel.tabs : state.panel.tabs.filter((t) => !filePath(t));
      const { active } = state.panel;
      return {
        ...patchSession(state, action.id, seen),
        view: 'chat',
        phone: 'chat',
        activeId: action.id,
        notice: state.notice?.sessionId === action.id ? null : state.notice,
        panel: { ...state.panel, tabs, active: active && !tabs.includes(active) ? (tabs.at(-1) ?? null) : active },
        selection: null,
        quote: to === from ? state.quote : null,
      };
    }
    case 'open-view':
      return { ...state, view: action.view, selection: null };
    case 'open-tab': {
      const { tabs } = state.panel;
      return { ...state, panel: { open: true, tabs: tabs.includes(action.tab) ? tabs : [...tabs, action.tab], active: action.tab } };
    }
    case 'close-tab': {
      const tabs = state.panel.tabs.filter((t) => t !== action.tab);
      const active = state.panel.active === action.tab ? (tabs.at(-1) ?? null) : state.panel.active;
      return { ...state, panel: { ...state.panel, tabs, active } };
    }
    case 'new-tab':
      return { ...state, panel: { ...state.panel, open: true, active: null } };
    case 'toggle-panel':
      return { ...state, panel: { ...state.panel, open: !state.panel.open } };
    case 'open-phone':
      return { ...state, phone: action.screen };
    case 'select':
      return { ...state, selection: action.selection };
    case 'quote':
      return { ...state, quote: action.quote, selection: null, typing: null };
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
      const quote = state.activeId === action.id ? state.quote : null;
      if (!text && !quote) return state;
      const script = SCRIPTED[text || (quote?.comment ?? '')];
      return patchSession({ ...state, typing: null, quote: null, selection: null }, action.id, (s) => ({
        ...s,
        status: 'working',
        items: [...s.items, quote ? { kind: 'user', text, quote } : { kind: 'user', text }],
        queue: script ?? demoReply(s.agent),
      }));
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
      const added = addSession(state, { project: action.project, agent: action.agent, prompt, title: titleFromPrompt(prompt) });
      return { ...added.state, activeId: added.session.id, view: 'chat', phone: 'chat', panel: PANEL_CLOSED, quote: null, selection: null };
    }
    case 'add-task': {
      const title = action.title.trim();
      if (!title) return state;
      const n = state.created + 1;
      const task: DemoTask = { id: `VIC-${60 + n}`, project: 'vicoa', title, status: action.status, priority: 2, labels: [], sessionId: null };
      return { ...state, created: n, tasks: [task, ...state.tasks] };
    }
    case 'start-task': {
      const task = state.tasks.find((t) => t.id === action.id);
      if (!task || task.sessionId !== null) return state;
      const added = addSession(state, { project: task.project, agent: action.agent, prompt: task.title, title: task.title });
      return {
        ...added.state,
        tasks: state.tasks.map((t) => (t.id === task.id ? { ...t, status: 'in_progress', sessionId: added.session.id } : t)),
      };
    }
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
      const added = addSession(state, automation);
      return {
        ...added.state,
        automations: state.automations.map((a) =>
          a.id === automation.id
            ? { ...a, runs: [{ id: added.session.id, when: 'Just now', running: true }, ...a.runs].slice(0, 5) }
            : a,
        ),
      };
    }
    case 'dismiss-notice':
      return state.notice ? { ...state, notice: null } : state;
    case 'set-scene': {
      const { settle = [], ...open } = action.scene;
      const settled = settle.reduce((now, id) => {
        const steps = now.sessions.find((s) => s.id === id)?.queue.length ?? 0;
        return Array.from({ length: steps }).reduce<DemoState>((s) => advance(s, id), now);
      }, state);
      const next = { ...settled, typing: null, selection: null, quote: null, prCard: null, notice: null, ...open };
      return next.view === 'chat' ? patchSession(next, next.activeId, seen) : next;
    }
    case 'reset':
      return action.state;
  }
}
