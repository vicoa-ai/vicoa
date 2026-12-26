/**
 * State of the landing page's live demo. The desktop window and the phone both
 * render this one state, which is why an answer given on either shows on both.
 */

export type AgentId = 'claude' | 'codex' | 'opencode' | 'gemini';

export type ToolName = 'Read' | 'Edit' | 'Bash' | 'Grep';

export type DemoQuestion = {
  prompt: string;
  options: { label: string; description: string }[];
};

export type DemoItem =
  | { kind: 'user'; text: string }
  | { kind: 'text'; text: string }
  /** `diff` joins the session's changes when the step is played. */
  | { kind: 'tool'; name: ToolName; detail: string; plus?: number; minus?: number; diff?: DemoDiff }
  | { kind: 'worked'; label: string }
  | { kind: 'question'; question: DemoQuestion; answer: number | null };

export type SessionStatus = 'working' | 'needs-you' | 'idle';

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };
export type DemoDiff = { path: string; lines: DiffLine[] };

export type DemoSession = {
  id: string;
  title: string;
  agent: AgentId;
  workspace: string;
  branch: string;
  status: SessionStatus;
  /** Shown at the right of the row once the session is idle. */
  time: string;
  items: DemoItem[];
  /** What the agent still has to do; one item is played per tick. */
  queue: DemoItem[];
  /** Played after the open question is answered. */
  afterAnswer: DemoItem[];
  diffs: DemoDiff[];
  /** The next message, which the tour types and sends by itself. */
  followUp?: { prompt: string; items: DemoItem[] };
};

export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done';

export type DemoTask = {
  id: string;
  title: string;
  status: TaskStatus;
  priority: 1 | 2 | 3 | 4;
  label: string;
  sessionId: string | null;
};

export type DemoAutomation = {
  id: string;
  title: string;
  schedule: string;
  agent: AgentId;
  prompt: string;
  enabled: boolean;
  runs: { id: string; when: string; running: boolean }[];
};

export type DemoView = 'chat' | 'tasks' | 'automations' | 'new';
export type PanelTab = 'files' | 'changes' | 'terminal';
export type PhoneScreen = 'sessions' | 'chat' | 'changes' | 'tasks' | 'automations';

export type DemoState = {
  view: DemoView;
  panel: PanelTab | null;
  phone: PhoneScreen;
  activeId: string;
  sessions: DemoSession[];
  tasks: DemoTask[];
  automations: DemoAutomation[];
  automationId: string;
  /** Counts sessions and runs made in the demo, for their ids. */
  created: number;
  /** The push notification on the phone. */
  notice: { sessionId: string; reason: 'input' | 'done' } | null;
  /** The session whose follow-up is being typed. */
  typing: string | null;
};

export type DemoAction =
  | { type: 'tick' }
  | { type: 'open-session'; id: string }
  | { type: 'open-view'; view: DemoView }
  | { type: 'open-panel'; tab: PanelTab | null }
  | { type: 'open-phone'; screen: PhoneScreen }
  | { type: 'answer'; id: string; option: number }
  | { type: 'send'; id: string; text: string }
  | { type: 'type-follow-up'; id: string }
  | { type: 'send-follow-up'; id: string }
  | { type: 'stop-typing' }
  | { type: 'start-session'; agent: AgentId; prompt: string }
  | { type: 'start-task'; id: string; agent: AgentId }
  | { type: 'open-automation'; id: string }
  | { type: 'toggle-automation'; id: string }
  | { type: 'run-automation'; id: string }
  | { type: 'dismiss-notice' }
  | { type: 'set-scene'; state: Partial<Pick<DemoState, 'view' | 'panel' | 'phone' | 'activeId' | 'notice'>> }
  | { type: 'reset'; state: DemoState };

export const AGENT_NAMES: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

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

function patchSession(
  state: DemoState,
  id: string,
  patch: (session: DemoSession) => DemoSession,
): DemoState {
  return { ...state, sessions: state.sessions.map((s) => (s.id === id ? patch(s) : s)) };
}

/** Play the next item of one working session. */
function advance(session: DemoSession): DemoSession {
  if (session.status !== 'working') return session;
  const [next, ...queue] = session.queue;
  if (!next) return { ...session, status: 'idle', time: 'now' };
  const status: SessionStatus = next.kind === 'question' ? 'needs-you' : queue.length === 0 ? 'idle' : 'working';
  const diffs = next.kind === 'tool' && next.diff ? [...session.diffs, next.diff] : session.diffs;
  return { ...session, items: [...session.items, next], queue, diffs, status, time: 'now' };
}

function newSession(state: DemoState, agent: AgentId, prompt: string, title: string): DemoSession {
  return {
    id: `new-${state.created + 1}`,
    title,
    agent,
    workspace: 'storefront',
    branch: branchFromPrompt(title),
    status: 'working',
    time: 'now',
    items: [{ kind: 'user', text: prompt }],
    queue: demoReply(agent),
    afterAnswer: [],
    diffs: [],
  };
}

export function demoReducer(state: DemoState, action: DemoAction): DemoState {
  switch (action.type) {
    case 'tick': {
      const sessions = state.sessions.map(advance);
      const finished = new Set(
        sessions.filter((s, i) => s.status === 'idle' && state.sessions[i].status === 'working').map((s) => s.id),
      );
      if (finished.size === 0 && sessions.every((s, i) => s === state.sessions[i])) return state;
      const stopped = sessions.find((s, i) => s.status !== 'working' && state.sessions[i].status === 'working');
      const onScreen = state.phone === 'chat' && stopped?.id === state.activeId;
      return {
        ...state,
        sessions,
        notice:
          stopped && !onScreen
            ? { sessionId: stopped.id, reason: stopped.status === 'needs-you' ? 'input' : 'done' }
            : state.notice,
        tasks: state.tasks.map((t) =>
          t.status === 'in_progress' && t.sessionId !== null && finished.has(t.sessionId)
            ? { ...t, status: 'in_review' }
            : t,
        ),
        automations: state.automations.map((a) =>
          a.runs.some((r) => r.running && finished.has(r.id))
            ? { ...a, runs: a.runs.map((r) => (finished.has(r.id) ? { ...r, running: false } : r)) }
            : a,
        ),
      };
    }
    case 'open-session':
      return {
        ...state,
        view: 'chat',
        phone: 'chat',
        activeId: action.id,
        notice: state.notice?.sessionId === action.id ? null : state.notice,
      };
    case 'open-view':
      return { ...state, view: action.view };
    case 'open-panel':
      return { ...state, panel: action.tab };
    case 'open-phone':
      return { ...state, phone: action.screen };
    case 'answer':
      return patchSession(state, action.id, (s) => {
        const question = openQuestion(s);
        if (!question || !question.question.options[action.option]) return s;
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
      if (!text) return state;
      return patchSession(state, action.id, (s) => ({
        ...s,
        status: 'working',
        items: [...s.items, { kind: 'user', text }],
        queue: demoReply(s.agent),
      }));
    }
    case 'type-follow-up': {
      const session = state.sessions.find((s) => s.id === action.id);
      return session?.followUp && session.status === 'idle' ? { ...state, typing: action.id } : state;
    }
    case 'send-follow-up': {
      if (state.typing !== action.id) return state;
      return patchSession({ ...state, typing: null }, action.id, ({ followUp, ...s }) =>
        followUp
          ? { ...s, status: 'working', items: [...s.items, { kind: 'user', text: followUp.prompt }], queue: followUp.items }
          : s,
      );
    }
    case 'stop-typing':
      return state.typing ? { ...state, typing: null } : state;
    case 'start-session': {
      const prompt = action.prompt.trim();
      if (!prompt) return state;
      const session = newSession(state, action.agent, prompt, titleFromPrompt(prompt));
      return {
        ...state,
        created: state.created + 1,
        sessions: [session, ...state.sessions],
        activeId: session.id,
        view: 'chat',
        phone: 'chat',
      };
    }
    case 'start-task': {
      const task = state.tasks.find((t) => t.id === action.id);
      if (!task || task.sessionId !== null) return state;
      const session = newSession(state, action.agent, task.title, `${task.id}: ${task.title}`);
      return {
        ...state,
        created: state.created + 1,
        sessions: [session, ...state.sessions],
        tasks: state.tasks.map((t) =>
          t.id === task.id ? { ...t, status: 'in_progress', sessionId: session.id } : t,
        ),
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
      const session = newSession(state, automation.agent, automation.prompt, automation.title);
      return {
        ...state,
        created: state.created + 1,
        sessions: [session, ...state.sessions],
        automations: state.automations.map((a) =>
          a.id === automation.id
            ? { ...a, runs: [{ id: session.id, when: 'Just now', running: true }, ...a.runs].slice(0, 5) }
            : a,
        ),
      };
    }
    case 'dismiss-notice':
      return state.notice ? { ...state, notice: null } : state;
    case 'set-scene':
      return { ...state, typing: null, ...action.state };
    case 'reset':
      return action.state;
  }
}
