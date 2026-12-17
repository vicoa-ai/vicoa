import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/components/agent_type_icon/agent_type_icon_widget.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';
import 'package:vicoa/flutter_flow/flutter_flow_theme.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/agent_chat/components/chat_usage_indicator.dart';
import 'package:vicoa/pages/usage/global_usage_source.dart';
import 'package:vicoa/pages/usage/home_usage_button.dart';
import 'package:vicoa/pages/usage/usage_settings_widget.dart';

import 'usage_fixtures.dart';

void main() {
  late FakeDaemons daemons;
  late DateTime now;
  late GlobalUsageSource usage;
  late GoRouter router;

  setUpAll(() async {
    kEnableDebugLogging = false;
    SharedPreferences.setMockInitialValues({});
    await FFAppState().initializePersistedState();
  });

  setUp(() {
    daemons = FakeDaemons()
      ..answers['alpha:claude'] = answer({'session': 20, 'weekly': 60}, key: 'a', label: 'ada@example.com', plan: 'Max 5x')
      ..answers['beta:claude'] = answer({'session': 45, 'weekly': 10}, key: 'b', label: 'grace@example.com');
    now = DateTime.now();
    usage = GlobalUsageSource(call: daemons.call, now: () => now)..setMachines([machine('alpha'), machine('beta')]);
    FFAppState().updateUserPreferences((_) => UserPreferences());
  });

  void pass(Duration time) {
    now = now.add(time);
    usage.setMachines([machine('alpha', heartbeat: now), machine('beta', heartbeat: now)]);
  }

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> pumpHome(WidgetTester tester, {Locale locale = const Locale('en')}) async {
    router = GoRouter(routes: [
      GoRoute(path: '/', builder: (_, __) => Scaffold(body: SafeArea(child: SingleChildScrollView(child: Column(children: [HomeUsageButton(source: usage)]))))),
      GoRoute(
        name: UsageSettingsWidget.routeName,
        path: UsageSettingsWidget.routePath,
        builder: (_, __) => UsageSettingsWidget(source: usage),
      ),
      GoRoute(path: '/chat', builder: (_, __) => const Scaffold(body: Text('chat'))),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(
      value: FFAppState(),
      child: MaterialApp.router(
        locale: locale,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        routerConfig: router,
      ),
    ));
    await settle(tester);
  }

  final button = find.byType(HomeUsageButton);
  final ring = find.descendant(of: button, matching: find.byWidgetPredicate((w) => w is CustomPaint && w.painter is UsageRingPainter));
  UsageRingPainter painted(WidgetTester tester) => tester.widget<CustomPaint>(ring).painter! as UsageRingPainter;
  AgentTypeIconWidget logo(WidgetTester tester) => tester.widget(find.descendant(of: button, matching: find.byType(AgentTypeIconWidget)));
  String? stored() => FFAppState().userPreferences.usageHomeWindow;

  Future<void> openSettings(WidgetTester tester) async {
    router.push(UsageSettingsWidget.routePath);
    await settle(tester);
  }

  Future<void> back(WidgetTester tester) async {
    router.pop();
    await settle(tester);
  }

  testWidgets('the ring shows the Claude 5-hour limit, stores that choice and opens a card per account', (tester) async {
    await pumpHome(tester);
    expect(painted(tester).pct, 45);
    expect(logo(tester).agentTypeName, 'claude');
    expect(stored(), 'claude:session');

    await tester.tap(button);
    await settle(tester);
    expect(find.text('Max 5x'), findsOneWidget);
    expect(find.text('ada@example.com · alpha'), findsOneWidget);
    expect(find.text('grace@example.com · beta'), findsOneWidget);
    expect(find.text('45% used'), findsOneWidget);
  });

  testWidgets('a single account is not labelled with its machines', (tester) async {
    usage.setMachines([machine('alpha')]);
    await pumpHome(tester);
    await tester.tap(button);
    await settle(tester);
    expect(find.text('ada@example.com'), findsOneWidget);
  });

  testWidgets('one limit is chosen at a time, and the ring follows it and the percent mode', (tester) async {
    await pumpHome(tester);
    await tester.tap(button);
    await settle(tester);
    await tester.tap(find.byTooltip('Usage settings'));
    await settle(tester);
    expect(find.byIcon(Icons.radio_button_checked_rounded), findsOneWidget);
    expect(find.textContaining('shows the one used most'), findsOneWidget);

    await tester.tap(find.text('Weekly'));
    await settle(tester);
    expect(find.byIcon(Icons.radio_button_checked_rounded), findsOneWidget);
    await tester.tap(find.byType(Switch).at(1));
    await settle(tester);
    expect(find.text('40% left'), findsOneWidget);
    await back(tester);
    expect(painted(tester).pct, 40);

    final saved = (await SharedPreferences.getInstance()).getString('ff_userPreferences')!;
    final restored = UserPreferences.fromJson(jsonDecode(saved));
    expect(restored.usageHomeWindow, 'claude:weekly');
    expect(restored.usageShowLeft, isTrue);
    expect(restored.usageOnHome, isTrue);
  });

  testWidgets('the ring turns red under 20% left, even with no arc to draw', (tester) async {
    FFAppState().updateUserPreferences((p) => p..usageHomeWindow = 'claude:session'..usageShowLeft = true);
    daemons.answers['beta:claude'] = answer({'session': 100}, key: 'b');
    await pumpHome(tester);
    final error = FlutterFlowTheme.of(tester.element(button)).error;
    expect(painted(tester).pct, 0);
    expect(painted(tester).color, error);
    expect(painted(tester).trackColor, error.withValues(alpha: 0.35));
  });

  testWidgets('a chosen limit with no data stays, empty, and is not swapped for another', (tester) async {
    FFAppState().updateUserPreferences((p) => p..usageHomeWindow = 'codex:weekly');
    await pumpHome(tester);
    expect(painted(tester).pct, isNull);
    expect(logo(tester).agentTypeName, 'codex');
    expect(logo(tester).muted, isTrue);
    expect(stored(), 'codex:weekly');

    await openSettings(tester);
    expect(find.text('The limit you chose has no data right now.'), findsOneWidget);
    expect(find.byIcon(Icons.radio_button_checked_rounded), findsNothing);
  });

  testWidgets('switched off, the ring is gone and nothing is asked; the settings page still reads', (tester) async {
    await pumpHome(tester);
    await openSettings(tester);
    await tester.tap(find.byType(Switch).first);
    await settle(tester);
    await back(tester);
    expect(ring, findsNothing);
    daemons.asked.clear();

    pass(const Duration(minutes: 6));
    await tester.pump(const Duration(minutes: 1));
    expect(daemons.asked, isEmpty);

    await openSettings(tester);
    expect(daemons.asked, hasLength(2));
    await tester.tap(find.byType(Switch).first);
    await settle(tester);
    await back(tester);
    expect(ring, findsOneWidget);
  });

  testWidgets('polls on screen, not under a chat or in the background, and catches up on return', (tester) async {
    Future<int> askedAfter(Duration time) async {
      daemons.asked.clear();
      pass(time);
      await tester.pump(const Duration(seconds: 15));
      return daemons.asked.length;
    }

    await pumpHome(tester);
    expect(await askedAfter(const Duration(minutes: 5)), 2);

    router.push('/chat');
    await settle(tester);
    expect(await askedAfter(const Duration(minutes: 6)), 0);
    await back(tester);
    expect(daemons.asked, hasLength(2));

    tester.binding
      ..handleAppLifecycleStateChanged(AppLifecycleState.inactive)
      ..handleAppLifecycleStateChanged(AppLifecycleState.hidden)
      ..handleAppLifecycleStateChanged(AppLifecycleState.paused);
    expect(await askedAfter(const Duration(minutes: 6)), 0);
    tester.binding
      ..handleAppLifecycleStateChanged(AppLifecycleState.hidden)
      ..handleAppLifecycleStateChanged(AppLifecycleState.inactive)
      ..handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await settle(tester);
    expect(daemons.asked, hasLength(2));
  });

  testWidgets('nothing shows without data', (tester) async {
    daemons.answers.clear();
    await pumpHome(tester);
    expect(tester.getSize(button).width, 0);
    expect(stored(), isNull);

    await openSettings(tester);
    expect(find.textContaining('No plan limits to show'), findsOneWidget);
  });

  for (final locale in AppLocalizations.supportedLocales) {
    testWidgets('long names fit a small phone with large text (${locale.languageCode})', (tester) async {
      tester.view
        ..physicalSize = const Size(320, 568)
        ..devicePixelRatio = 1.0;
      tester.platformDispatcher.textScaleFactorTestValue = 1.6;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);

      const agents = ['claude', 'codex', 'copilot'];
      const windows = {'session': 100.0, 'weekly': 88.0, 'A model with a long name weekly': 77.0, 'Another long model name weekly': 66.0};
      for (final id in ['alpha', 'beta']) {
        for (final agent in agents) {
          daemons.answers['$id:$agent'] =
              answer(windows, key: '$id-$agent', label: 'a.rather.long.address.that.has.to.wrap.for.$id@example.com', plan: 'Business Premium Plus');
        }
      }
      usage.setMachines([for (final id in ['alpha', 'beta']) machine(id, name: 'a machine with a long name $id', agents: agents)]);

      await pumpHome(tester, locale: locale);
      expect(tester.takeException(), isNull);

      await tester.tap(button);
      await settle(tester);
      expect(tester.takeException(), isNull);
      await tester.tap(find.byIcon(Icons.tune_rounded));
      await settle(tester);
      final list = tester.state<ScrollableState>(find.descendant(of: find.byType(ListView), matching: find.byType(Scrollable))).position;
      for (var i = 0; i < 100 && list.extentAfter > 0; i++) {
        await tester.drag(find.byType(ListView), const Offset(0, -300));
        await tester.pump();
        expect(tester.takeException(), isNull);
      }
      expect(list.extentAfter, 0);
      expect(find.byIcon(Icons.radio_button_unchecked_rounded), findsWidgets);
    });
  }
}
