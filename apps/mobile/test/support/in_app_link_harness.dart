import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/widgets/markdown_text_builder.dart';
import 'package:vicoa/custom_code/widgets/reference_chip.dart';
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/index.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';

String uuid(int n) => '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';

/// Stands in for [MainTabsWidget], which clears a tab request once it has taken
/// it.
class FakeTabs extends StatefulWidget {
  const FakeTabs({super.key, required this.child});

  final Widget child;

  @override
  State<FakeTabs> createState() => _FakeTabsState();
}

class _FakeTabsState extends State<FakeTabs> {
  final _requested = MainTabsController.instance.requestedTab;

  void _take() => _requested.value = -1;

  @override
  void initState() {
    super.initState();
    _requested.addListener(_take);
    WidgetsBinding.instance.addPostFrameCallback((_) => _take());
  }

  @override
  void dispose() {
    _requested.removeListener(_take);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

GoRouter linkTestRouter({
  required Widget tabs,
  Map<String, String> messageBySessionId = const {},
  String initialLocation = '/',
  bool tabsTakeRequests = false,
}) {
  Widget shell() => tabsTakeRequests ? tabs : FakeTabs(child: tabs);
  return GoRouter(
      navigatorKey: appNavigatorKey,
      initialLocation: initialLocation,
      routes: [
        GoRoute(path: '/', builder: (_, __) => shell()),
        GoRoute(name: HomeWidget.routeName, path: HomeWidget.routePath, builder: (_, __) => shell()),
        GoRoute(name: StartSessionWidget.routeName, path: StartSessionWidget.routePath, builder: (_, __) => const Scaffold(body: Text('start session'))),
        GoRoute(
          name: WebPreviewWidget.routeName,
          path: WebPreviewWidget.routePath,
          builder: (_, state) => Scaffold(body: Text('preview ${(state.extra! as Map)['initialUrl']}')),
        ),
        GoRoute(
          name: AgentChatWidget.routeName,
          path: AgentChatWidget.routePath,
          builder: (_, state) {
            final id = state.pathParameters['instanceId']!;
            return Scaffold(
              body: SafeArea(
                child: Column(children: [
                  Text('chat $id'),
                  Builder(builder: (context) => buildMarkdownText(context, messageBySessionId[id] ?? '', false, onSendMessage: (_) {})),
                ]),
              ),
            );
          },
        ),
      ],
    );
}

Future<void> pumpRouter(WidgetTester tester, GoRouter router) async {
  await tester.pumpWidget(ChangeNotifierProvider.value(
    value: FFAppState(),
    child: MaterialApp.router(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      routerConfig: router,
    ),
  ));
  await settle(tester);
}

Future<void> openChat(WidgetTester tester, String id) async {
  appNavigatorKey.currentContext!.pushNamed(AgentChatWidget.routeName, pathParameters: {'instanceId': id});
  await settle(tester);
}

/// Long enough for a page or sheet to finish moving.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 14; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Finder chip(String title) => find.ancestor(of: find.textContaining(title), matching: find.byType(ReferenceChip));

Future<void> tapLink(WidgetTester tester, String text) async {
  final inApp = chip(text).hitTestable();
  inApp.evaluate().isEmpty ? await tester.tapOnText(find.textRange.ofSubstring(text)) : await tester.tap(inApp);
  await settle(tester);
}
