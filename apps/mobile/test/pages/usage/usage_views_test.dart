import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/usage/global_usage_source.dart';
import 'package:vicoa/pages/usage/home_usage_line.dart';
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
      GoRoute(path: '/', builder: (_, __) => Scaffold(body: SafeArea(child: SingleChildScrollView(child: Column(children: [HomeUsageLine(source: usage)]))))),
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

  final line = find.byType(HomeUsageLine);
  Finder onLine(String text) => find.descendant(of: line, matching: find.text(text));

  Future<void> openSettings(WidgetTester tester) async {
    router.push(UsageSettingsWidget.routePath);
    await settle(tester);
  }

  Future<void> back(WidgetTester tester) async {
    router.pop();
    await settle(tester);
  }

  testWidgets('the line shows the tightest window and opens a card per account', (tester) async {
    await pumpHome(tester);
    expect(onLine('60%'), findsOneWidget);
    expect(onLine('wk'), findsOneWidget);
    expect(onLine('45%'), findsNothing);

    await tester.tap(onLine('60%'));
    await settle(tester);
    expect(find.text('Max 5x'), findsOneWidget);
    expect(find.text('ada@example.com · alpha'), findsOneWidget);
    expect(find.text('grace@example.com · beta'), findsOneWidget);
    expect(find.text('45% used'), findsOneWidget);
    expect(find.byType(Checkbox), findsNothing);
  });

  testWidgets('a single account is not labelled with its machines', (tester) async {
    usage.setMachines([machine('alpha')]);
    await pumpHome(tester);
    await tester.tap(onLine('60%'));
    await settle(tester);
    expect(find.text('ada@example.com'), findsOneWidget);
  });

  testWidgets('ticks and percent mode change the line and are stored', (tester) async {
    await pumpHome(tester);
    await tester.tap(onLine('60%'));
    await settle(tester);
    await tester.tap(find.byTooltip('Usage settings'));
    await settle(tester);

    await tester.tap(find.text('Session').first);
    await tester.tap(find.text('Weekly').first);
    await settle(tester);
    await tester.tap(find.byType(Switch).at(1));
    await settle(tester);
    expect(find.text('55% left'), findsOneWidget);
    await back(tester);

    expect(onLine('55%'), findsOneWidget);
    expect(onLine('5h'), findsOneWidget);
    expect(onLine('wk'), findsNothing);

    final stored = (await SharedPreferences.getInstance()).getString('ff_userPreferences')!;
    final restored = UserPreferences.fromJson(jsonDecode(stored));
    expect(restored.usageHomeWindows, ['claude:session']);
    expect(restored.usageShowLeft, isTrue);
    expect(restored.usageOnHome, isTrue);
  });

  testWidgets('switched off, the line is gone and nothing is asked; the settings page still reads', (tester) async {
    await pumpHome(tester);
    await openSettings(tester);
    await tester.tap(find.byType(Switch).first);
    await settle(tester);
    await back(tester);
    expect(find.text('60%'), findsNothing);
    daemons.asked.clear();

    pass(const Duration(minutes: 6));
    await tester.pump(const Duration(minutes: 1));
    expect(daemons.asked, isEmpty);

    await openSettings(tester);
    expect(daemons.asked, hasLength(2));
    await tester.tap(find.byType(Switch).first);
    await settle(tester);
    await back(tester);
    expect(onLine('60%'), findsOneWidget);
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
    expect(tester.getSize(line).height, 0);

    await openSettings(tester);
    expect(find.textContaining('No plan limits to show'), findsOneWidget);
  });

  for (final locale in AppLocalizations.supportedLocales) {
    testWidgets('every window ticked fits a small phone with large text (${locale.languageCode})', (tester) async {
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
      FFAppState().updateUserPreferences(
          (p) => p..usageHomeWindows = [for (final agent in agents) for (final id in windows.keys) '$agent:$id']);

      await pumpHome(tester, locale: locale);
      expect(tester.takeException(), isNull);
      expect(onLine('100%'), findsNWidgets(3));
      expect(onLine('A model with a long name'), findsNWidgets(3));

      await tester.tap(onLine('100%').first);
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
      expect(find.byType(Checkbox), findsWidgets);
    });
  }
}
