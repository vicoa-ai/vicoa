import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/pages/home/home_widget.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';
import '../../support/posthog_recorder.dart';

/// Mirrors MainTabsWidget's IndexedStack.
class _Tabs extends StatelessWidget {
  const _Tabs({required this.shown, required this.rebuilds});

  final ValueNotifier<int> shown;
  final ValueNotifier<int> rebuilds;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<int>(
        valueListenable: shown,
        builder: (_, tab, __) => ValueListenableBuilder<int>(
          valueListenable: rebuilds,
          builder: (_, __, ___) => IndexedStack(
            index: tab,
            children: const [HomeWidget(), Scaffold(body: Text('tasks'))],
          ),
        ),
      );
}

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  late FakeVicoaApi api;
  final recorder = PostHogRecorder();

  setUp(() {
    api = FakeVicoaApi();
    FFAppState().cachedAgentInstances = [];
    FFAppState().cachedMachines = [];
    recorder.start();
  });

  tearDown(() {
    recorder.expectOnlyFixedValues();
    recorder.stop();
  });

  Map<String, dynamic> machine(int n) => {'id': uuid(100 + n), 'name': 'alpha-$n', 'is_online': true};

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 2));
  }

  testWidgets('Home records home_viewed once: pumped, rebuilt, and left for another tab and back', (tester) => api.run(() async {
        api.responses.addAll({
          '/api/v1/agent-instances': <Object>[],
          '/api/v1/projects': <Object>[],
          '/api/v1/machines': {'machines': [machine(1), machine(2)]},
        });
        final shown = ValueNotifier(0), rebuilds = ValueNotifier(0);
        await pumpRouter(tester, linkTestRouter(tabs: _Tabs(shown: shown, rebuilds: rebuilds)));
        await tester.pump(const Duration(seconds: 1));
        expect(recorder.only('home_viewed'), {'machine_count': 2, 'has_sessions': false});

        for (var i = 0; i < 3; i++) {
          rebuilds.value++;
          await settle(tester);
        }
        shown.value = 1;
        await settle(tester);
        expect(find.text('tasks'), findsOneWidget);
        shown.value = 0;
        await settle(tester);
        await tester.pump(const Duration(seconds: 1));
        expect(recorder.count('home_viewed'), 1);
        await close(tester);
      }));

  testWidgets('a second Home in the same launch, as after signing out and in, records nothing more', (tester) => api.run(() async {
        api.responses.addAll({
          '/api/v1/agent-instances': [
            {'id': uuid(1), 'name': 'Alpha', 'status': 'ACTIVE', 'agent_type_name': 'claude', 'started_at': '2026-12-01T10:00:00Z'},
          ],
          '/api/v1/projects': <Object>[],
          '/api/v1/machines': {'machines': <Object>[]},
        });
        final shown = ValueNotifier(0), rebuilds = ValueNotifier(0);
        await pumpRouter(tester, linkTestRouter(tabs: _Tabs(shown: shown, rebuilds: rebuilds)));
        await tester.pump(const Duration(seconds: 1));
        expect(recorder.only('home_viewed'), {'machine_count': 0, 'has_sessions': true});
        await close(tester);

        await pumpRouter(tester, linkTestRouter(tabs: _Tabs(shown: shown, rebuilds: rebuilds)));
        await tester.pump(const Duration(seconds: 1));
        expect(recorder.count('home_viewed'), 1);
        await close(tester);
      }));
}
