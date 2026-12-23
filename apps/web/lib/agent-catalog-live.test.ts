import { describe, test, expect } from 'vitest';
import {
  AGENT_CATALOG_FALLBACK,
  agentById,
  catalogWithCachedModels,
  defaultEffortFor,
  defaultsFor,
  effortChoices,
  familyEffortChoices,
  nearestEffort,
  pickerModels,
  reconcileAgainst,
  runningSessionAgent,
  sessionConfigSummaryRows,
  toSpawnMetadata,
  type CachedAgentEntry,
} from './agent-catalog';

/** The catalog with one machine's lists merged in, as the pickers build it. */
function withMachine(lists: Record<string, CachedAgentEntry[]>) {
  return catalogWithCachedModels(AGENT_CATALOG_FALLBACK, lists);
}

const CODEX_LIVE: CachedAgentEntry[] = [
  {
    id: 'gpt-6-luna',
    label: 'GPT-6-Luna',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    default_effort: 'medium',
    is_default: true,
  },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', efforts: ['low', 'medium', 'high'], default_effort: 'high' },
  {
    id: 'gpt-5.6-terra',
    label: 'GPT-5.6-Terra',
    efforts: ['low', 'medium', 'high', 'xhigh', 'ultra'],
    default_effort: 'medium',
    hidden: true,
    more: true,
  },
];

const CLAUDE_LIVE: CachedAgentEntry[] = [
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'off'], is_default: true },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'off'] },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', efforts: [] },
  { id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'], more: true },
];

describe('the machine names the default model', () => {
  test("the CLI's default wins over the catalog's, which isn't listed if the account lacks it", () => {
    const codex = agentById(withMachine({ codex: CODEX_LIVE }), 'codex')!;
    expect(codex.models!.map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.6-terra']);
    expect(codex.models!.filter((m) => m.is_default).map((m) => m.id)).toEqual(['gpt-6-luna']);
    expect(defaultsFor(withMachine({ codex: CODEX_LIVE }), 'codex').model).toBe('gpt-6-luna');
  });

  test('a catalog default model is no longer moved to the top of a list that lacks it', () => {
    // Before: the catalog's concrete default (gpt-5.5) was prepended as if it
    // were the "let the agent pick" sentinel.
    const codex = agentById(withMachine({ codex: [{ id: 'gpt-6-luna', label: 'GPT-6-Luna' }] }), 'codex')!;
    expect(codex.models!.map((m) => m.id)).toEqual(['gpt-6-luna']);
  });

  test('the sentinel stays while the CLI names no default, and goes once it does', () => {
    const quiet = agentById(withMachine({ pi: [{ id: 'anthropic/claude-x', label: 'Claude X' }] }), 'pi')!;
    expect(quiet.models!.map((m) => m.id)).toEqual(['default', 'anthropic/claude-x']);
    const named = agentById(
      withMachine({ pi: [{ id: 'anthropic/claude-x', label: 'Claude X', is_default: true }] }),
      'pi',
    )!;
    expect(named.models!.map((m) => m.id)).toEqual(['anthropic/claude-x']);
  });
});

describe('effortChoices', () => {
  test("a model's own efforts, in the direction the agent's list reads", () => {
    const catalog = withMachine({ claude: CLAUDE_LIVE, codex: CODEX_LIVE });
    const claude = agentById(catalog, 'claude')!;
    const sonnet = claude.models!.find((m) => m.id === 'claude-sonnet-5-5');
    expect(effortChoices(claude, sonnet).map((e) => e.id)).toEqual(['max', 'xhigh', 'high', 'medium', 'low', 'off']);
    const codex = agentById(catalog, 'codex')!;
    const terra = codex.models!.find((m) => m.id === 'gpt-5.6-terra');
    expect(effortChoices(codex, terra)).toEqual([
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'Extra High' },
      { id: 'ultra', label: 'Ultra' },
    ]);
  });

  test('a model the CLI says has no effort setting offers none', () => {
    const claude = agentById(withMachine({ claude: CLAUDE_LIVE }), 'claude')!;
    const haiku = claude.models!.find((m) => m.id === 'claude-haiku-4-5');
    expect(effortChoices(claude, haiku)).toEqual([]);
    expect(reconcileAgainst({ agent: 'claude', model: 'claude-haiku-4-5', thinking_effort: 'high' }, withMachine({ claude: CLAUDE_LIVE })).thinking_effort).toBeUndefined();
  });

  test('without a machine list, the catalog list for the agent', () => {
    const claude = agentById(AGENT_CATALOG_FALLBACK, 'claude')!;
    expect(effortChoices(claude, undefined).map((e) => e.id)).toEqual(['max', 'xhigh', 'high', 'medium', 'low', 'off']);
  });

  test("an agent with no list keeps its CLI's order and labels the ids", () => {
    const opencode = agentById(
      withMachine({ opencode: [{ id: 'openai/gpt-x', label: 'GPT X', efforts: ['minimal', 'low', 'high'] }] }),
      'opencode',
    )!;
    const model = opencode.models!.find((m) => m.id === 'openai/gpt-x');
    expect(effortChoices(opencode, model)).toEqual([
      { id: 'minimal', label: 'Minimal' },
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ]);
  });
});

describe('default effort', () => {
  test("Codex starts a model on the effort Codex itself would", () => {
    const catalog = withMachine({ codex: CODEX_LIVE });
    expect(reconcileAgainst({ agent: 'codex', model: 'gpt-5.6-luna' }, catalog).reasoning_effort).toBe('high');
    expect(reconcileAgainst({ agent: 'codex', model: 'gpt-6-luna' }, catalog).reasoning_effort).toBe('medium');
  });

  test("Claude takes the agent's default, moved to the nearest effort the model has", () => {
    const claude = agentById(AGENT_CATALOG_FALLBACK, 'claude')!;
    expect(defaultEffortFor(claude, { id: 'x', label: 'X', efforts: ['low', 'medium', 'high'] })).toBe('high');
    expect(defaultEffortFor(claude, { id: 'x', label: 'X', efforts: ['low', 'medium', 'max'] })).toBe('medium');
  });

  test("OpenCode and the ACP agents keep the model's own (nothing sent)", () => {
    const catalog = withMachine({ opencode: [{ id: 'openai/gpt-x', label: 'GPT X', efforts: ['low', 'high'] }] });
    const config = reconcileAgainst({ agent: 'opencode', model: 'openai/gpt-x' }, catalog);
    expect(config.thinking_effort).toBeUndefined();
    expect(toSpawnMetadata(config)).not.toHaveProperty('thinking_effort');
  });

  test('nearestEffort prefers the lower of two equally close', () => {
    expect(nearestEffort('high', ['medium', 'xhigh'])).toBe('medium');
    expect(nearestEffort('high', ['low', 'max'])).toBe('low');
    expect(nearestEffort('weird', ['low', 'max'])).toBe('low');
    expect(nearestEffort('high', [])).toBeUndefined();
  });
});

describe('a remembered selection', () => {
  test('keeps its effort while the model takes it, and gets it back on a model that does', () => {
    const catalog = withMachine({ codex: CODEX_LIVE });
    const stored = { agent: 'codex', model: 'gpt-5.6-terra', reasoning_effort: 'ultra' };
    expect(reconcileAgainst(stored, catalog).reasoning_effort).toBe('ultra');
    // Switching model: the shown effort falls back, the stored one is untouched.
    expect(reconcileAgainst({ ...stored, model: 'gpt-6-luna' }, catalog).reasoning_effort).toBe('medium');
  });

  test("is kept as is while the machine's list hasn't loaded", () => {
    const stored = { agent: 'pi', model: 'anthropic/claude-x', thinking_effort: 'xhigh' };
    const loading = reconcileAgainst(stored, AGENT_CATALOG_FALLBACK, { keepUnlistedModel: true });
    expect(loading.model).toBe('anthropic/claude-x');
    expect(loading.thinking_effort).toBe('xhigh');
    // Once loaded without it, the default shows (and is what a spawn sends).
    expect(reconcileAgainst(stored, AGENT_CATALOG_FALLBACK).model).toBe('default');
  });

  test('an agent the catalog has never heard of is left alone while loading', () => {
    const stored = { agent: 'my-provider', model: 'x', thinking_effort: 'high' };
    expect(reconcileAgainst(stored, AGENT_CATALOG_FALLBACK, { keepUnlistedModel: true })).toEqual(stored);
    expect(reconcileAgainst(stored, AGENT_CATALOG_FALLBACK)).toEqual({ agent: 'my-provider' });
  });
});

describe('model ids that carry their effort (Antigravity)', () => {
  const AGY_LIVE: CachedAgentEntry[] = [
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', family: 'gemini-3.8-flash', family_label: 'Gemini 3.8 Flash', effort: 'high', is_default: true },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)', family: 'gemini-3.8-flash', family_label: 'Gemini 3.8 Flash', effort: 'low' },
    { id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)', family: 'gemini-3.1-pro', family_label: 'Gemini 3.1 Pro', effort: 'high' },
    { id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro (Low)', family: 'gemini-3.1-pro', family_label: 'Gemini 3.1 Pro', effort: 'low' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Thinking)' },
  ];
  const agy = agentById(withMachine({ antigravity: AGY_LIVE }), 'antigravity')!;

  test('one picker row per model, standing for the selected id', () => {
    expect(pickerModels(agy, 'gemini-3.8-flash-low')).toEqual([
      { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash' },
      // Another family keeps the current effort.
      { id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro' },
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Thinking)' },
    ]);
  });

  test("the effort picker switches between one model's ids", () => {
    expect(familyEffortChoices(agy, 'gemini-3.1-pro-low')).toEqual([
      { id: 'high', label: 'High', modelId: 'gemini-3.1-pro-high' },
      { id: 'low', label: 'Low', modelId: 'gemini-3.1-pro-low' },
    ]);
    expect(familyEffortChoices(agy, 'claude-sonnet-4-6')).toEqual([]);
  });

  test("the CLI's default is the default, and no effort is sent apart from the id", () => {
    const config = defaultsFor(withMachine({ antigravity: AGY_LIVE }), 'antigravity');
    expect(config.model).toBe('gemini-3.8-flash-high');
    expect(toSpawnMetadata(config)).toEqual({ model: 'gemini-3.8-flash-high', permission_mode: 'default' });
  });
});

describe('model order', () => {
  test("the picker lists every model in the machine's order, older and hidden ones included", () => {
    const codex = agentById(withMachine({ codex: CODEX_LIVE }), 'codex')!;
    expect(pickerModels(codex, 'gpt-6-luna').map((m) => m.id)).toEqual(CODEX_LIVE.map((e) => e.id));
    const claude = agentById(withMachine({ claude: CLAUDE_LIVE }), 'claude')!;
    expect(pickerModels(claude, undefined).map((m) => m.id)).toEqual(CLAUDE_LIVE.map((e) => e.id));
  });
});

describe('spawn and summary', () => {
  test('OpenCode and the ACP agents send a picked effort', () => {
    expect(toSpawnMetadata({ agent: 'opencode', model: 'openai/gpt-x', thinking_effort: 'high' })).toEqual({
      model: 'openai/gpt-x',
      thinking_effort: 'high',
    });
    expect(toSpawnMetadata({ agent: 'cursor', model: 'auto', thinking_effort: 'low' })).toEqual({ thinking_effort: 'low' });
  });

  test('the summary names any agent\'s effort, with a label for ids the catalog lacks', () => {
    expect(sessionConfigSummaryRows(AGENT_CATALOG_FALLBACK, { agent: 'codex', reasoning_effort: 'ultra' })[1]).toEqual([
      'Reasoning - Ultra',
    ]);
    expect(sessionConfigSummaryRows(AGENT_CATALOG_FALLBACK, { agent: 'pi', thinking_effort: 'medium' })).toEqual([
      ['Pi'],
      ['Effort - Medium'],
    ]);
  });
});

describe('a running session\'s picker', () => {
  const SESSION_CLAUDE: CachedAgentEntry[] = CLAUDE_LIVE.slice(0, 3);
  const MACHINE_CLAUDE: CachedAgentEntry[] = [
    ...CLAUDE_LIVE,
    { id: 'claude-sonnet-9-1', label: 'Sonnet 9.1', efforts: ['low', 'high'], is_default: true },
  ];

  test('lists what the session reported, without the catalog sentinel', () => {
    const claude = runningSessionAgent(AGENT_CATALOG_FALLBACK, 'claude', SESSION_CLAUDE, 'claude-opus-5-5', MACHINE_CLAUDE)!;
    expect(claude.models!.map((m) => m.id)).toEqual(SESSION_CLAUDE.map((e) => e.id));
  });

  test("adds the model it runs from the machine's list when its own lacks it", () => {
    const claude = runningSessionAgent(AGENT_CATALOG_FALLBACK, 'claude', SESSION_CLAUDE, 'claude-sonnet-9-1', MACHINE_CLAUDE)!;
    expect(pickerModels(claude, 'claude-sonnet-9-1').map((m) => [m.id, m.label])).toEqual([
      ['claude-sonnet-5-5', 'Sonnet 5.5'],
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-haiku-4-5', 'Haiku 4.5'],
      ['claude-sonnet-9-1', 'Sonnet 9.1'],
    ]);
    const added = claude.models!.find((m) => m.id === 'claude-sonnet-9-1')!;
    expect(effortChoices(claude, added).map((e) => e.id).sort()).toEqual(['high', 'low']);
  });

  test("the added model doesn't take the session's default", () => {
    const claude = runningSessionAgent(AGENT_CATALOG_FALLBACK, 'claude', SESSION_CLAUDE, 'claude-sonnet-9-1', MACHINE_CLAUDE)!;
    expect(claude.models!.filter((m) => m.is_default).map((m) => m.id)).toEqual(['claude-sonnet-5-5']);
  });

  test('adds it to the catalog list when the session reported none', () => {
    const claude = runningSessionAgent(AGENT_CATALOG_FALLBACK, 'claude', [], 'claude-sonnet-9-1', MACHINE_CLAUDE)!;
    const catalogIds = agentById(AGENT_CATALOG_FALLBACK, 'claude')!.models!.map((m) => m.id);
    expect(claude.models!.map((m) => m.id)).toEqual([...catalogIds, 'claude-sonnet-9-1']);
  });

  test('leaves the list alone when the machine does not know the model either', () => {
    const claude = runningSessionAgent(AGENT_CATALOG_FALLBACK, 'claude', SESSION_CLAUDE, 'claude-made-up', MACHINE_CLAUDE)!;
    expect(claude.models!.map((m) => m.id)).toEqual(SESSION_CLAUDE.map((e) => e.id));
  });
});
