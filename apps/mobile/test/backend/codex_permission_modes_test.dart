import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';

/// Twin of `apps/web/lib/codex-permission-modes.test.ts`.
void main() {
  const plain = [
    {'id': 'default', 'label': 'Ask for approval'},
    {'id': 'auto', 'label': 'Approve for me'},
    {'id': 'bypassPermissions', 'label': 'Full Access'},
    {'id': 'readOnly', 'label': 'Read Only'},
  ];
  final custom = [
    {'id': 'default', 'label': 'Custom (config.toml)'},
    {'id': 'ask', 'label': 'Ask for approval'},
    ...plain.skip(1),
    {'id': 'profile:docs', 'label': 'docs'},
  ];

  AgentCatalog onMachine([List<Map<String, String>>? modes]) => catalogWithCachedModels(
        agentCatalogFallback(),
        {'codex': CachedAgentEntry.listFromJson([{'id': 'gpt-6-luna', 'label': 'GPT-6-Luna', 'is_default': true}])},
        cachedModes: {if (modes != null) 'codex': modes},
      );

  /// What a picker lists: opt-in entries need a model that names them.
  List<String> offered(AgentCatalog catalog) => [for (final e in catalog.agentById('codex')!.permissionModes) if (!e.optIn) '${e.id}: ${e.label}'];

  String? modeOf(String? mode, AgentCatalog catalog, {bool keepUnlistedModel = false}) =>
      SessionConfig(agent: 'codex', permissionMode: mode).reconcileAgainst(catalog, keepUnlistedModel: keepUnlistedModel).permissionMode;

  test('the modes are the ones the machine reported', () {
    expect(offered(onMachine(custom)), [for (final m in custom) '${m['id']}: ${m['label']}']);
    expect(modeOf(null, onMachine(custom)), 'default');
    expect(modeOf('profile:docs', onMachine(custom)), 'profile:docs');
  });

  test('without a report they are the two an older daemon takes', () {
    expect(offered(onMachine()), ['default: Default', 'bypassPermissions: Full Access']);
    expect(modeOf('auto', onMachine()), 'default');
  });

  test('a remembered mode is kept until the list has loaded', () {
    expect(modeOf('profile:docs', agentCatalogFallback(), keepUnlistedModel: true), 'profile:docs');
    expect(modeOf(null, agentCatalogFallback(), keepUnlistedModel: true), 'default');
    expect(modeOf('profile:docs', onMachine(plain)), 'default');
  });

  test('a mode has a name even where no list names it', () {
    final codex = agentCatalogFallback().agentById('codex');
    expect(permissionModeLabel(codex, 'auto'), 'Approve for me');
    expect(permissionModeLabel(codex, 'profile:docs'), 'docs');
  });

  group('catalogForAutomations', () {
    test('calls the default what an unattended run does, and offers asking', () {
      final catalog = catalogForAutomations(onMachine(plain));
      expect(offered(catalog), ['default: Approve for me', 'ask: Ask for approval', 'bypassPermissions: Full Access', 'readOnly: Read Only']);
      expect(modeOf(null, catalog), 'default');
      expect(modeOf('auto', catalog), 'default');
    });

    test('changes nothing where the default is the config, auto review is ruled out, or nothing was reported', () {
      for (final modes in [custom, plain.where((m) => m['id'] != 'auto').toList(), null]) {
        expect(offered(catalogForAutomations(onMachine(modes))), offered(onMachine(modes)));
      }
    });
  });
}
