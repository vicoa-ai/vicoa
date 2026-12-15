import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';

import '../../support/in_app_link_harness.dart';

final chatA = uuid(1), chatB = uuid(2), item = uuid(3);

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  final tabs = MainTabsController.instance;
  final launched = <Object?>[];

  setUp(() {
    launched.clear();
    tabs
      ..openTaskId.value = null
      ..openAutomationId.value = null
      ..requestedTab.value = -1;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('plugins.flutter.io/url_launcher'),
        (call) async {
      launched.add((call.arguments as Map)['url']);
      return true;
    });
  });

  Future<void> openChatA(WidgetTester tester, String message, {String? inChatB, String initialLocation = '/'}) async {
    await pumpRouter(
      tester,
      linkTestRouter(
        tabs: const Scaffold(body: Text('tabs')),
        messageBySessionId: {chatA: message, if (inChatB != null) chatB: inChatB},
        initialLocation: initialLocation,
      ),
    );
    await openChat(tester, chatA);
  }

  Future<void> back(WidgetTester tester) async {
    appNavigatorKey.currentContext!.pop();
    await settle(tester);
  }

  testWidgets('a session link opens its chat over the one it is in', (tester) async {
    await openChatA(tester, 'Picked up in [that session](/dashboard/sessions/$chatB).');
    await tapLink(tester, 'that session');
    expect(find.text('chat $chatB'), findsOneWidget);
    expect(launched, isEmpty);
    await back(tester);
    expect(find.text('chat $chatA'), findsOneWidget);
  });

  testWidgets('a task link closes the chat and asks the tabs for the task', (tester) async {
    await openChatA(tester, 'Filed [#VIC-42](/dashboard/tasks/$item).');
    await tapLink(tester, '#VIC-42');
    expect(find.text('tabs'), findsOneWidget);
    expect(tabs.openTaskId.value, item);
    expect(launched, isEmpty);
  });

  testWidgets('an automation link closes the chat and asks the tabs for the automation', (tester) async {
    await openChatA(tester, 'Runs as [#nightly](/dashboard/automation?automation=$item).');
    await tapLink(tester, '#nightly');
    expect(find.text('tabs'), findsOneWidget);
    expect(tabs.openAutomationId.value, item);
    expect(launched, isEmpty);
  });

  testWidgets('a task link closes every chat above the tabs', (tester) async {
    await openChatA(tester, '[next](/dashboard/sessions/$chatB)', inChatB: '[#VIC-42](/dashboard/tasks/$item)');
    await tapLink(tester, 'next');
    await tapLink(tester, '#VIC-42');
    expect(find.text('tabs'), findsOneWidget);
    expect(find.textContaining('chat '), findsNothing);
    expect(appNavigatorKey.currentState!.canPop(), isFalse);
  });

  testWidgets('a link to the session on screen stays there, and back leaves it', (tester) async {
    await openChatA(tester, 'This is [this session](/dashboard/sessions/$chatA).');
    await tapLink(tester, 'this session');
    expect(find.text('chat $chatA'), findsOneWidget);
    await back(tester);
    expect(find.text('tabs'), findsOneWidget);
  });

  testWidgets('a link to a session further down goes back to it', (tester) async {
    await openChatA(tester, '[next](/dashboard/sessions/$chatB)', inChatB: '[back there](/dashboard/sessions/$chatA)');
    await tapLink(tester, 'next');
    await tapLink(tester, 'back there');
    expect(find.text('chat $chatA'), findsOneWidget);
    expect(find.text('chat $chatB', skipOffstage: false), findsNothing);
    await back(tester);
    expect(find.text('tabs'), findsOneWidget);
  });

  testWidgets('two quick taps on a link open one chat', (tester) async {
    await openChatA(tester, '[next](/dashboard/sessions/$chatB)');
    final link = tester.getCenter(find.text('next', findRichText: true));
    await tester.tapAt(link);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(link);
    await settle(tester);
    expect(find.text('chat $chatB'), findsOneWidget);
    await back(tester);
    expect(find.text('chat $chatA'), findsOneWidget);
  });

  testWidgets('a task link works when the app was opened without its tabs', (tester) async {
    await openChatA(tester, '[#VIC-42](/dashboard/tasks/$item)', initialLocation: '/start-session');
    await tapLink(tester, '#VIC-42');
    expect(find.text('tabs'), findsOneWidget);
    expect(find.text('start session'), findsNothing);
    expect(tabs.openTaskId.value, item);
  });

  testWidgets('an https link still goes to the system', (tester) async {
    await openChatA(tester, '[docs](https://example.com/dashboard/tasks/$item)');
    await tapLink(tester, 'docs');
    expect(launched, ['https://example.com/dashboard/tasks/$item']);
    expect(find.text('chat $chatA'), findsOneWidget);
  });

  testWidgets('a tunnel link still opens the web preview', (tester) async {
    await openChatA(tester, '[preview](https://alpha.trycloudflare.com/dashboard/tasks/$item)');
    await tapLink(tester, 'preview');
    expect(find.text('preview https://alpha.trycloudflare.com/dashboard/tasks/$item'), findsOneWidget);
    expect(launched, isEmpty);
  });
}
