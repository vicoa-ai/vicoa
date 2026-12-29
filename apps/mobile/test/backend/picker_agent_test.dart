import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';

final _custom = CatalogAgent.fromJson({
  'id': 'custom',
  'label': 'Custom',
  'models': [
    {
      'id': 'a',
      'label': 'A',
      'efforts': ['low', 'mystery', 'max', 'high']
    },
    {'id': 'pro-low', 'label': 'Pro Low', 'family': 'pro', 'family_label': 'Pro', 'effort': 'low'},
    {'id': 'pro-high', 'label': 'Pro High', 'family': 'pro', 'family_label': 'Pro', 'effort': 'high'},
  ],
});

void main() {
  test('lists the most effort first, and one without a rank last', () {
    expect(pickerAgent(_custom, model: 'a', effort: 'high').efforts.map((e) => e.id), ['max', 'high', 'low', 'mystery']);
  });

  test('offers to leave the effort to an agent without a list of its own', () {
    final offered = pickerAgent(_custom, model: 'a', offerDefaultEffort: true);
    expect((offered.efforts.first.id, offered.effort, offered.effortText), ('', '', 'Default'));
    expect(pickerAgent(_custom, model: 'a').effort, isNull);
  });

  test('picks the effort of a family by its model', () {
    final agent = pickerAgent(_custom, model: 'pro-low');
    expect((agent.modelLabel, agent.effortText), ('Pro', 'Low'));
    expect(agent.efforts.map((e) => e.modelId), ['pro-high', 'pro-low']);
  });

  test('calls the agent by its name when it picks its own model', () {
    expect(pickerAgent(_custom, model: 'default').modelLabel, 'Custom');
    expect(pickerAgent(_custom, model: 'unlisted').modelLabel, 'unlisted');
  });

  test('names a model the session no longer lists from the built-in catalog', () {
    final claude = agentCatalogFallback().agentById('claude')!;
    final known = claude.models!.first;
    expect(modelName(CatalogAgent.fromJson({'id': 'claude', 'label': 'Claude Code'}), known.id), (model: known.label, effort: null));
    expect(modelName(_custom, 'pro-low'), (model: 'Pro', effort: 'Low'));
    expect(modelName(null, 'gone'), (model: 'gone', effort: null));
  });

  test('asks only Claude and Codex for their own default model', () {
    expect(modelToAskFor('claude', 'default'), 'default');
    expect(modelToAskFor('opencode', 'default'), isNull);
    expect(modelToAskFor('opencode', 'x/y'), 'x/y');
  });
}
