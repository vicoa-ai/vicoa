// Pickers driven by a machine's own model lists (backend
// `protocol/agent_models.py`): each model's efforts, the CLI's default model
// and effort, the model order, and Antigravity's ids that carry their effort.
// Mirrors apps/web/lib/agent-catalog-live.test.ts.
import 'package:flutter_test/flutter_test.dart';

import 'package:vicoa/backend/agent_catalog.dart';

/// The catalog with one machine's lists merged in, as the pickers build it.
AgentCatalog _withMachine(Map<String, List<CachedAgentEntry>> lists) => catalogWithCachedModels(agentCatalogFallback(), lists);

List<String> _ids(CatalogAgent agent) => agent.models!.map((m) => m.id).toList();

CatalogModel _model(CatalogAgent agent, String id) => agent.models!.firstWhere((m) => m.id == id);

const _codexLive = [
  CachedAgentEntry(id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', isDefault: true),
  CachedAgentEntry(id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', efforts: ['low', 'medium', 'high'], defaultEffort: 'high'),
  CachedAgentEntry(id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'ultra'], defaultEffort: 'medium', hidden: true, more: true),
];

const _claudeLive = [
  CachedAgentEntry(id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'off'], isDefault: true),
  CachedAgentEntry(id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'off']),
  CachedAgentEntry(id: 'claude-haiku-4-5', label: 'Haiku 4.5', efforts: []),
  CachedAgentEntry(id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'], more: true),
];

const _agyLive = [
  CachedAgentEntry(id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', family: 'gemini-3.8-flash', familyLabel: 'Gemini 3.8 Flash', effort: 'high', isDefault: true),
  CachedAgentEntry(id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)', family: 'gemini-3.8-flash', familyLabel: 'Gemini 3.8 Flash', effort: 'low'),
  CachedAgentEntry(id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)', family: 'gemini-3.1-pro', familyLabel: 'Gemini 3.1 Pro', effort: 'high'),
  CachedAgentEntry(id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro (Low)', family: 'gemini-3.1-pro', familyLabel: 'Gemini 3.1 Pro', effort: 'low'),
  CachedAgentEntry(id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Thinking)'),
];

void main() {
  // sessionConfigSummaryRows localizes its effort row via tr().
  TestWidgetsFlutterBinding.ensureInitialized();

  group('CachedAgentEntry.fromJson', () {
    test('reads every fact and type-checks it', () {
      final entry = CachedAgentEntry.fromJson({
        'id': 'gpt-6-luna',
        'label': 'GPT-6-Luna',
        'efforts': ['low', 42, 'high'],
        'default_effort': 'high',
        'is_default': true,
        'more': 'yes',
        'hidden': true,
        'family': 7,
        'effort': 'high',
      })!;
      expect(entry.efforts, ['low', 'high']);
      expect(entry.defaultEffort, 'high');
      expect(entry.isDefault, isTrue);
      expect(entry.more, isFalse);
      expect(entry.hidden, isTrue);
      expect(entry.family, isNull);
      expect(entry.effort, 'high');
    });

    test('an entry from an older daemon has only an id and a label', () {
      final entry = CachedAgentEntry.fromJson({'id': 'x'})!;
      expect(entry.label, 'x');
      // Unknown, not "no efforts": the catalog's list applies.
      expect(entry.efforts, isNull);
      expect(CachedAgentEntry.fromJson({'label': 'no id'}), isNull);
      expect(CachedAgentEntry.listFromJson([{'id': 'a'}, 'junk', {'id': 'b'}]).map((e) => e.id), ['a', 'b']);
    });
  });

  group('the machine names the default model', () {
    test("the CLI's default wins over the catalog's, which isn't listed if the account lacks it", () {
      final codex = _withMachine({'codex': _codexLive}).agentById('codex')!;
      expect(_ids(codex), ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.6-terra']);
      expect(codex.models!.where((m) => m.isDefault).map((m) => m.id), ['gpt-6-luna']);
      expect(SessionConfig.defaultsFor(_withMachine({'codex': _codexLive}), 'codex').model, 'gpt-6-luna');
    });

    test('a catalog default model is no longer moved to the top of a list that lacks it', () {
      // Before: the catalog's concrete default (gpt-5.5) was prepended as if
      // it were the "let the agent pick" sentinel.
      final codex = _withMachine({
        'codex': const [CachedAgentEntry(id: 'gpt-6-luna', label: 'GPT-6-Luna')],
      }).agentById('codex')!;
      expect(_ids(codex), ['gpt-6-luna']);
    });

    test('the sentinel stays while the CLI names no default, and goes once it does', () {
      final quiet = _withMachine({
        'pi': const [CachedAgentEntry(id: 'anthropic/claude-x', label: 'Claude X')],
      }).agentById('pi')!;
      expect(_ids(quiet), ['default', 'anthropic/claude-x']);
      final named = _withMachine({
        'pi': const [CachedAgentEntry(id: 'anthropic/claude-x', label: 'Claude X', isDefault: true)],
      }).agentById('pi')!;
      expect(_ids(named), ['anthropic/claude-x']);
    });
  });

  group('effortChoices', () {
    test("a model's own efforts, in the direction the agent's list reads", () {
      final catalog = _withMachine({'claude': _claudeLive, 'codex': _codexLive});
      final claude = catalog.agentById('claude')!;
      expect(effortChoices(claude, _model(claude, 'claude-sonnet-5-5')).map((e) => e.id), ['max', 'xhigh', 'high', 'medium', 'low', 'off']);
      final codex = catalog.agentById('codex')!;
      final terra = effortChoices(codex, _model(codex, 'gpt-5.6-terra'));
      expect(terra.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'ultra']);
      expect(terra.map((e) => e.label), ['Low', 'Medium', 'High', 'Extra High', 'Ultra']);
    });

    test('a model the CLI says has no effort setting offers none', () {
      final catalog = _withMachine({'claude': _claudeLive});
      final claude = catalog.agentById('claude')!;
      expect(effortChoices(claude, _model(claude, 'claude-haiku-4-5')), isEmpty);
      final config = SessionConfig(agent: 'claude', model: 'claude-haiku-4-5', thinkingEffort: 'high').reconcileAgainst(catalog);
      expect(config.thinkingEffort, isNull);
    });

    test('without a machine list, the catalog list for the agent', () {
      final claude = agentCatalogFallback().agentById('claude')!;
      expect(effortChoices(claude, null).map((e) => e.id), ['max', 'xhigh', 'high', 'medium', 'low', 'off']);
    });

    test("an agent with no list keeps its CLI's order and labels the ids", () {
      final opencode = _withMachine({
        'opencode': const [CachedAgentEntry(id: 'openai/gpt-x', label: 'GPT X', efforts: ['minimal', 'low', 'high'])],
      }).agentById('opencode')!;
      final choices = effortChoices(opencode, _model(opencode, 'openai/gpt-x'));
      expect(choices.map((e) => e.id), ['minimal', 'low', 'high']);
      expect(choices.map((e) => e.label), ['Minimal', 'Low', 'High']);
    });

    test('an id no list names still gets a readable label', () {
      expect(effortLabel('extra_deep'), 'Extra Deep');
      expect(effortLabel('xhigh', agentCatalogFallback().agentById('codex')), 'Extra High');
    });
  });

  group('default effort', () {
    test('Codex starts a model on the effort Codex itself would', () {
      final catalog = _withMachine({'codex': _codexLive});
      expect(SessionConfig(agent: 'codex', model: 'gpt-5.6-luna').reconcileAgainst(catalog).reasoningEffort, 'high');
      expect(SessionConfig(agent: 'codex', model: 'gpt-6-luna').reconcileAgainst(catalog).reasoningEffort, 'medium');
    });

    test("Claude takes the agent's default, moved to the nearest effort the model has", () {
      final claude = agentCatalogFallback().agentById('claude')!;
      expect(defaultEffortFor(claude, CatalogModel(id: 'x', label: 'X', efforts: ['low', 'medium', 'high'])), 'high');
      expect(defaultEffortFor(claude, CatalogModel(id: 'x', label: 'X', efforts: ['low', 'medium', 'max'])), 'medium');
    });

    test('no Claude model in the fallback starts above high', () {
      // The per-model `xhigh` defaults (Fable 5, Opus 5, Opus 4.8, Opus 4.7)
      // are gone: every model starts on the agent-level `high`.
      final catalog = agentCatalogFallback();
      final claude = catalog.agentById('claude')!;
      expect(claude.models!.where((m) => m.defaultThinkingEffort != null), isEmpty);
      for (final id in ['claude-fable-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7']) {
        expect(SessionConfig(agent: 'claude', model: id).reconcileAgainst(catalog).thinkingEffort, 'high', reason: id);
      }
    });

    test("OpenCode and the ACP agents keep the model's own (nothing sent)", () {
      final catalog = _withMachine({
        'opencode': const [CachedAgentEntry(id: 'openai/gpt-x', label: 'GPT X', efforts: ['low', 'high'])],
      });
      final config = SessionConfig(agent: 'opencode', model: 'openai/gpt-x').reconcileAgainst(catalog);
      expect(config.thinkingEffort, isNull);
      expect(config.toSpawnMetadata().containsKey('thinking_effort'), isFalse);
    });

    test('nearestEffort prefers the lower of two equally close', () {
      expect(nearestEffort('high', ['medium', 'xhigh']), 'medium');
      expect(nearestEffort('high', ['low', 'max']), 'low');
      expect(nearestEffort('weird', ['low', 'max']), 'low');
      expect(nearestEffort('high', []), isNull);
    });
  });

  group('a remembered selection', () {
    test('keeps its effort while the model takes it, and gets it back on a model that does', () {
      final catalog = _withMachine({'codex': _codexLive});
      final stored = SessionConfig(agent: 'codex', model: 'gpt-5.6-terra', reasoningEffort: 'ultra');
      expect(stored.reconcileAgainst(catalog).reasoningEffort, 'ultra');
      // Switching model: the shown effort falls back, the stored one is untouched.
      final switched = stored.merged(model: 'gpt-6-luna');
      expect(switched.reasoningEffort, 'ultra');
      expect(switched.reconcileAgainst(catalog).reasoningEffort, 'medium');
      expect(switched.merged(model: 'gpt-5.6-terra').reconcileAgainst(catalog).reasoningEffort, 'ultra');
    });

    test("is kept as is while the machine's list hasn't loaded", () {
      final stored = SessionConfig(agent: 'pi', model: 'anthropic/claude-x', thinkingEffort: 'xhigh');
      final loading = stored.reconcileAgainst(agentCatalogFallback(), keepUnlistedModel: true);
      expect(loading.model, 'anthropic/claude-x');
      expect(loading.thinkingEffort, 'xhigh');
      // Once loaded without it, the default shows (and is what a spawn sends).
      expect(stored.reconcileAgainst(agentCatalogFallback()).model, 'default');
    });

    test('an agent the catalog has never heard of is left alone while loading', () {
      final stored = SessionConfig(agent: 'my-provider', model: 'x', thinkingEffort: 'high');
      expect(stored.reconcileAgainst(agentCatalogFallback(), keepUnlistedModel: true).toJson(), stored.toJson());
      expect(stored.reconcileAgainst(agentCatalogFallback()).toJson(), {'agent': 'my-provider'});
    });

    test('an empty effort clears it, and an absent one keeps it', () {
      final stored = SessionConfig(agent: 'opencode', model: 'openai/gpt-x', thinkingEffort: 'high', opencodeMode: 'plan');
      expect(stored.merged(effort: '').thinkingEffort, isNull);
      expect(stored.merged(model: 'default').thinkingEffort, 'high');
      expect(stored.merged(model: 'default').opencodeMode, 'plan');
      // Codex keeps it in the other field.
      expect(SessionConfig(agent: 'codex').merged(effort: 'low').reasoningEffort, 'low');
      expect(SessionConfig(agent: 'codex').merged(effort: 'low').thinkingEffort, isNull);
    });
  });

  group('model ids that carry their effort (Antigravity)', () {
    final agy = _withMachine({'antigravity': _agyLive}).agentById('antigravity')!;

    test('one picker row per model, standing for the selected id', () {
      expect(pickerModels(agy, 'gemini-3.8-flash-low'), const [
        PickerModel(id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash'),
        // Another family keeps the current effort.
        PickerModel(id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro'),
        PickerModel(id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Thinking)'),
      ]);
    });

    test("the effort picker switches between one model's ids", () {
      expect(familyEffortChoices(agy, 'gemini-3.1-pro-low'), const [
        FamilyEffortChoice(id: 'high', label: 'High', modelId: 'gemini-3.1-pro-high'),
        FamilyEffortChoice(id: 'low', label: 'Low', modelId: 'gemini-3.1-pro-low'),
      ]);
      expect(familyEffortChoices(agy, 'claude-sonnet-4-6'), isEmpty);
    });

    test("the CLI's default is the default, and no effort is sent apart from the id", () {
      final config = SessionConfig.defaultsFor(_withMachine({'antigravity': _agyLive}), 'antigravity');
      expect(config.model, 'gemini-3.8-flash-high');
      expect(config.toSpawnMetadata(), {'model': 'gemini-3.8-flash-high', 'permission_mode': 'default'});
    });
  });

  group('model order', () {
    test("the picker lists every model in the machine's order, older and hidden ones included", () {
      final codex = _withMachine({'codex': _codexLive}).agentById('codex')!;
      expect(pickerModels(codex, 'gpt-6-luna').map((m) => m.id), [for (final e in _codexLive) e.id]);
      final claude = _withMachine({'claude': _claudeLive}).agentById('claude')!;
      expect(pickerModels(claude, null).map((m) => m.id), [for (final e in _claudeLive) e.id]);
    });
  });

  group('the in-session gear', () {
    test("offers only the models the session reported, with each one's efforts", () {
      final claude = sessionGearAgent(agentCatalogFallback(), 'claude', _claudeLive)!;
      expect(_ids(claude), ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5', 'claude-opus-4-6']);
      expect(effortChoices(claude, _model(claude, 'claude-opus-4-6')).map((e) => e.id), ['max', 'high', 'medium', 'low']);
    });

    test("drops the catalog's \"let the agent pick\" sentinel", () {
      final opencode = sessionGearAgent(agentCatalogFallback(), 'opencode', const [CachedAgentEntry(id: 'openai/gpt-x', label: 'GPT X')])!;
      expect(_ids(opencode), ['openai/gpt-x']);
    });

    test("is the catalog's agent when the session reported nothing", () {
      final cursor = sessionGearAgent(agentCatalogFallback(), 'cursor', const [])!;
      expect(_ids(cursor), ['auto', 'composer-2.5']);
      expect(sessionGearAgent(agentCatalogFallback(), 'my-provider', const []), isNull);
    });

    test('the Pi family offers an effort, an ACP agent only what its model reports', () {
      final pi = sessionGearAgent(agentCatalogFallback(), 'pi', const [CachedAgentEntry(id: 'anthropic/claude-x', label: 'Claude X')])!;
      expect(effortChoices(pi, _model(pi, 'anthropic/claude-x')), isNotEmpty);
      final cursor = sessionGearAgent(agentCatalogFallback(), 'cursor', const [
        CachedAgentEntry(id: 'gpt-x', label: 'GPT X', efforts: ['low', 'high']),
        CachedAgentEntry(id: 'composer-2.5', label: 'Composer 2.5'),
      ])!;
      expect(effortChoices(cursor, _model(cursor, 'gpt-x')).map((e) => e.id), ['low', 'high']);
      expect(effortChoices(cursor, _model(cursor, 'composer-2.5')), isEmpty);
    });

    const machineClaude = [
      ..._claudeLive,
      CachedAgentEntry(id: 'claude-sonnet-9-1', label: 'Sonnet 9.1', efforts: ['low', 'high'], isDefault: true),
    ];

    test("adds the model the session runs from the machine's list when its own lacks it", () {
      final session = _claudeLive.sublist(0, 3);
      final claude = sessionGearAgent(agentCatalogFallback(), 'claude', session, runningModelId: 'claude-sonnet-9-1', machineModels: machineClaude)!;
      expect(pickerModels(claude, 'claude-sonnet-9-1').map((m) => [m.id, m.label]), [
        ['claude-sonnet-5-5', 'Sonnet 5.5'],
        ['claude-opus-5-5', 'Opus 5.5'],
        ['claude-haiku-4-5', 'Haiku 4.5'],
        ['claude-sonnet-9-1', 'Sonnet 9.1'],
      ]);
      expect((effortChoices(claude, _model(claude, 'claude-sonnet-9-1')).map((e) => e.id).toList()..sort()), ['high', 'low']);
    });

    test("the added model doesn't take the session's default", () {
      final claude = sessionGearAgent(agentCatalogFallback(), 'claude', _claudeLive.sublist(0, 3), runningModelId: 'claude-sonnet-9-1', machineModels: machineClaude)!;
      expect(claude.models!.where((m) => m.isDefault).map((m) => m.id), ['claude-sonnet-5-5']);
    });

    test('adds it to the catalog list when the session reported none', () {
      final claude = sessionGearAgent(agentCatalogFallback(), 'claude', const [], runningModelId: 'claude-sonnet-9-1', machineModels: machineClaude)!;
      expect(_ids(claude), [..._ids(agentCatalogFallback().agentById('claude')!), 'claude-sonnet-9-1']);
    });

    test('leaves the list alone when the session lists the model, or the machine lacks it', () {
      final session = _claudeLive.sublist(0, 3);
      final listed = sessionGearAgent(agentCatalogFallback(), 'claude', session, runningModelId: 'claude-opus-5-5', machineModels: machineClaude)!;
      expect(_ids(listed), [for (final e in session) e.id]);
      final unknown = sessionGearAgent(agentCatalogFallback(), 'claude', session, runningModelId: 'claude-made-up', machineModels: machineClaude)!;
      expect(_ids(unknown), [for (final e in session) e.id]);
    });
  });

  group('spawn and summary', () {
    test('OpenCode and the ACP agents send a picked effort', () {
      expect(SessionConfig(agent: 'opencode', model: 'openai/gpt-x', thinkingEffort: 'high').toSpawnMetadata(), {
        'model': 'openai/gpt-x',
        'thinking_effort': 'high',
      });
      expect(SessionConfig(agent: 'cursor', model: 'auto', thinkingEffort: 'low').toSpawnMetadata(), {'thinking_effort': 'low'});
    });

    test("the summary names any agent's effort, with a label for ids the catalog lacks", () {
      final catalog = agentCatalogFallback();
      expect(sessionConfigSummaryRows(catalog, SessionConfig(agent: 'codex', reasoningEffort: 'ultra'))[1], ['Reasoning - Ultra']);
      expect(sessionConfigSummaryRows(catalog, SessionConfig(agent: 'pi', thinkingEffort: 'medium')), [
        ['Pi'],
        ['Effort - Medium'],
      ]);
    });
  });
}
