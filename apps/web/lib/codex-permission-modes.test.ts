import { describe, expect, test } from 'vitest';
import {
  AGENT_CATALOG_FALLBACK,
  agentById,
  catalogForAutomations,
  catalogWithCachedModels,
  permissionModeLabel,
  reconcileAgainst,
  sessionConfigSummaryRows,
  type CachedAgentEntry,
} from './agent-catalog';
import { buildPermissionModeRequestMessage, extractControlSettingValue } from './session-control-messages';

const MODELS: CachedAgentEntry[] = [{ id: 'gpt-6-luna', label: 'GPT-6-Luna', is_default: true }];
const PLAIN: CachedAgentEntry[] = [
  { id: 'default', label: 'Ask for approval' },
  { id: 'auto', label: 'Approve for me' },
  { id: 'bypassPermissions', label: 'Full Access' },
  { id: 'readOnly', label: 'Read Only' },
];
const CUSTOM: CachedAgentEntry[] = [
  { id: 'default', label: 'Custom (config.toml)' },
  { id: 'ask', label: 'Ask for approval' },
  ...PLAIN.slice(1),
  { id: 'profile:docs', label: 'docs' },
];

function onMachine(modes?: CachedAgentEntry[]) {
  return catalogWithCachedModels(
    AGENT_CATALOG_FALLBACK,
    { codex: MODELS },
    { modes: modes ? { codex: modes } : {} },
  );
}

/** What a picker lists: `opt_in` entries need a model that names them. */
function offered(catalog: typeof AGENT_CATALOG_FALLBACK) {
  const modes = agentById(catalog, 'codex')?.permission_modes ?? [];
  return modes.filter((m) => !m.opt_in).map((m) => `${m.id}: ${m.label}`);
}

function modeOf(permission_mode: string | undefined, catalog = onMachine(), keepUnlistedModel = false) {
  return reconcileAgainst({ agent: 'codex', permission_mode }, catalog, { keepUnlistedModel }).permission_mode;
}

describe('Codex permission modes', () => {
  test('are the ones the machine reported', () => {
    expect(offered(onMachine(CUSTOM))).toEqual(CUSTOM.map((m) => `${m.id}: ${m.label}`));
    expect(modeOf(undefined, onMachine(CUSTOM))).toBe('default');
    expect(modeOf('profile:docs', onMachine(CUSTOM))).toBe('profile:docs');
  });

  test('are the two an older daemon takes when it reported none', () => {
    expect(offered(onMachine())).toEqual(['default: Default', 'bypassPermissions: Full Access']);
    expect(modeOf('auto')).toBe('default');
  });

  test('a remembered one is kept until the list has loaded', () => {
    expect(modeOf('profile:docs', AGENT_CATALOG_FALLBACK, true)).toBe('profile:docs');
    expect(modeOf(undefined, AGENT_CATALOG_FALLBACK, true)).toBe('default');
    expect(modeOf('profile:docs', onMachine(PLAIN))).toBe('default');
  });

  test('have a name even where no list names them', () => {
    const codex = agentById(AGENT_CATALOG_FALLBACK, 'codex');
    expect(permissionModeLabel(codex, 'auto')).toBe('Approve for me');
    expect(permissionModeLabel(codex, 'profile:docs')).toBe('docs');
    expect(sessionConfigSummaryRows(AGENT_CATALOG_FALLBACK, { agent: 'codex', permission_mode: 'readOnly' })[1]).toEqual([
      'Read Only',
    ]);
  });
});

describe('catalogForAutomations', () => {
  test('calls the default what an unattended run does, and offers asking', () => {
    const catalog = catalogForAutomations(onMachine(PLAIN));
    expect(offered(catalog)).toEqual([
      'default: Approve for me',
      'ask: Ask for approval',
      'bypassPermissions: Full Access',
      'readOnly: Read Only',
    ]);
    expect(modeOf(undefined, catalog)).toBe('default');
  });

  test('a saved auto becomes the default, which does the same', () => {
    expect(modeOf('auto', catalogForAutomations(onMachine(PLAIN)))).toBe('default');
  });

  test.each([
    ['the default is the config', CUSTOM],
    ['auto review is ruled out', PLAIN.filter((m) => m.id !== 'auto')],
    ['nothing was reported', undefined],
  ])('changes nothing where %s', (_case, modes) => {
    expect(offered(catalogForAutomations(onMachine(modes)))).toEqual(offered(onMachine(modes)));
  });

  test('leaves the other agents alone', () => {
    const catalog = onMachine(PLAIN);
    const others = (c: typeof catalog) => c.agents.filter((a) => a.id !== 'codex');
    expect(others(catalogForAutomations(catalog))).toEqual(others(catalog));
  });
});

test('a change of mode is named as the menu names it', () => {
  const message = buildPermissionModeRequestMessage('profile:docs', 'docs');
  expect(message.startsWith('Change the permission mode to docs. ')).toBe(true);
  expect(extractControlSettingValue(message, 'permission_mode')).toBe('profile:docs');
});
