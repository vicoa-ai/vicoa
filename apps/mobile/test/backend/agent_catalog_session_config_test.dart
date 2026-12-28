import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/backend/agent_catalog.dart';

void main() {
  final catalog = agentCatalogFallback();

  group('SessionConfig.defaultsFor', () {
    test('claude default permission_mode is "auto"', () {
      // Mirrors Claude Code, which starts new sessions in auto mode.
      final config = SessionConfig.defaultsFor(catalog, 'claude');
      expect(config.permissionMode, 'auto');
    });
  });
}
