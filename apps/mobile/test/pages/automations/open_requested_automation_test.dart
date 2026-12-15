import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/pages/automations/automations_widget.dart';
import 'package:vicoa/pages/main_tabs/main_tabs_controller.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

const _path = '/api/v1/automations';
const _notFound = "Couldn't find this automation";

final nightly = uuid(1), weekly = uuid(2), chat = uuid(90);

Map<String, dynamic> automation(String id, String title) => {
      'id': id,
      'title': title,
      'prompt': 'Summarise $title',
      'machine_id': 'm1',
      'directory': '/home/ada/alpha',
      'session_config': {'agent': 'claude'},
      'schedule_kind': 'recurring',
      'frequency': {'kind': 'daily', 'time': '09:00'},
      'timezone': 'UTC',
      'enabled': true,
      'next_run_at': '2099-01-01T09:00:00Z',
    };

/// Only the editor has the title in a text field.
Finder editorOf(String title) => find.widgetWithText(TextField, title);

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  final tabs = MainTabsController.instance;
  late FakeVicoaApi api;

  void serve(List<Map<String, dynamic>> automations) => api.responses[_path] = automations;

  setUp(() {
    api = FakeVicoaApi();
    api.responses.addAll({'/api/v1/projects': [], '/api/v1/machines': []});
    tabs.openAutomationId.value = null;
    // The editor asks the device for its zone before it opens.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('flutter_timezone'), (_) async => {'identifier': 'UTC'});
  });

  void tabTest(String name, Future<void> Function(WidgetTester) body) => testWidgets(
        name,
        (tester) => api.run(() async {
          serve([automation(nightly, 'Nightly')]);
          await pumpRouter(
            tester,
            linkTestRouter(tabs: const AutomationsWidget(), messageBySessionId: {chat: 'Runs as [#weekly](/dashboard/automation?automation=$weekly).'}),
          );
          await body(tester);
          await tester.pumpWidget(const SizedBox());
          // Outlasts the idle-close timer `VicoaWsClient` starts when the editor closes.
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  Future<void> request(WidgetTester tester, String id) async {
    tabs.showAutomation(id);
    await settle(tester);
  }

  tabTest('an automation in the loaded list opens without a reload', (tester) async {
    final loads = api.getsOf(_path);
    await request(tester, nightly);
    expect(editorOf('Nightly'), findsOneWidget);
    expect(api.getsOf(_path), loads);
  });

  tabTest('a link to one created after the list loaded opens it after one reload', (tester) async {
    final loads = api.getsOf(_path);
    serve([automation(nightly, 'Nightly'), automation(weekly, 'Weekly')]);
    await openChat(tester, chat);
    await tapLink(tester, '#weekly');
    expect(find.text('chat $chat'), findsNothing);
    expect(editorOf('Weekly'), findsOneWidget);
    expect(api.getsOf(_path), loads + 1);
  });

  tabTest('one that does not exist says so, and the next request still opens', (tester) async {
    await request(tester, weekly);
    expect(find.text(_notFound), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await settle(tester);
    expect(find.text(_notFound), findsNothing);

    await request(tester, nightly);
    expect(editorOf('Nightly'), findsOneWidget);
  });

  tabTest('a later request replaces one that is still being looked up', (tester) async {
    serve([automation(nightly, 'Nightly'), automation(weekly, 'Weekly')]);
    tabs.showAutomation(weekly);
    await request(tester, nightly);
    expect(editorOf('Nightly'), findsOneWidget);
    expect(editorOf('Weekly'), findsNothing);
  });
}
