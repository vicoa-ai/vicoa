import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:share_plus_platform_interface/share_plus_platform_interface.dart';
import 'package:url_launcher_platform_interface/url_launcher_platform_interface.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/components/connect_computer/connect_computer_widget.dart';
import 'package:vicoa/components/getting_started/getting_started_checklist.dart';
import 'package:vicoa/components/welcome_demo/welcome_demo_card.dart';

import '../support/fake_vicoa_api.dart';
import '../support/in_app_link_harness.dart';
import '../support/posthog_recorder.dart';

const _onboardingPath = '/api/v1/onboarding';
const _sendEmail = 'POST /api/v1/emails/send';

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  late FakeVicoaApi api;
  late FakeUrlLauncher launcher;
  // `SharePlus` keeps the platform it first saw, so one fake for the file.
  final share = FakeShare();
  final recorder = PostHogRecorder();

  setUp(() {
    api = FakeVicoaApi();
    api.responses[_onboardingPath] = {'machine_connected': false, 'message_sent': false};
    api.responses[_sendEmail] = {'ok': true};
    launcher = FakeUrlLauncher();
    UrlLauncherPlatform.instance = launcher;
    share.shared.clear();
    SharePlatform.instance = share;
    FFAppState().gettingStartedDismissed = false;
    FFAppState().gettingStartedCollapsed = false;
    FFAppState().gettingStartedActivated = false;
    FFAppState().updateSettingStruct((s) => s..welcomeGetStartedEmailSent = false);
    recorder.start();
  });

  tearDown(() {
    recorder.expectOnlyFixedValues();
    recorder.stop();
  });

  void eventTest(String name, Widget Function() page, Future<void> Function(WidgetTester) body) => testWidgets(
        name,
        (tester) => api.run(() async {
          await pumpRouter(tester, linkTestRouter(tabs: Scaffold(body: SingleChildScrollView(child: page()))));
          await body(tester);
          await tester.pumpWidget(const SizedBox());
          await tester.pump(const Duration(seconds: 2));
        }),
      );

  Future<void> tap(WidgetTester tester, Finder finder) async {
    await tester.tap(finder);
    await settle(tester);
  }

  Widget checklist({int sessionCount = 0}) => GettingStartedChecklist(sessionCount: sessionCount, onStartSession: () async {});

  group('getting-started checklist', () {
    eventTest('shown once with its progress', checklist, (tester) async {
      expect(find.text('Get started'), findsOneWidget);
      expect(recorder.only('setup_checklist_shown'), {'completed': 0, 'total': 3});
    });

    eventTest(
      'shown once per launch though Home builds a copy in its empty state and another above the list',
      () => Column(children: [checklist(), checklist()]),
      (tester) async {
        expect(find.text('Get started'), findsNWidgets(2));
        expect(recorder.count('setup_checklist_shown'), 1);
      },
    );

    eventTest('each step tapped names its step', checklist, (tester) async {
      await tap(tester, find.text('Start a session'));
      await tap(tester, find.text('Send a message'));
      expect(recorder.names, ['setup_checklist_shown', 'setup_checklist_step_click', 'setup_checklist_step_click']);
      expect([for (final (_, p) in recorder.events.skip(1)) p['step']], ['session', 'message']);
    });

    eventTest('dismissed, with how many steps were done', checklist, (tester) async {
      await tap(tester, find.byTooltip('Dismiss'));
      expect(find.text('Get started'), findsNothing);
      expect(recorder.only('setup_checklist_dismissed'), {'completed': 0});
    });

    eventTest('the connect item opens the sheet; its email button sends, then the download button opens the page', checklist,
        (tester) async {
      await tap(tester, find.text('Connect a computer'));
      expect(find.text('Email me the setup link'), findsOneWidget);
      await tap(tester, find.text('Email me the setup link'));
      expect(find.text('Setup link sent'), findsOneWidget);
      await tap(tester, find.text('Or open vicoa.ai/download'));
      expect(recorder.names, [
        'setup_checklist_shown',
        'setup_checklist_step_click',
        'connect_sheet_opened',
        'connect_email_link_sent',
        'connect_download_opened',
      ]);
      expect(recorder.only('setup_checklist_step_click'), {'step': 'connect'});
      expect(recorder.only('connect_email_link_sent'), {'ok': true});
      expect(launcher.launched, ['https://vicoa.ai/download']);
    });

    for (final (name, failure) in [('answers 500', 500 as Object), ('never reaches the server', http.ClientException('Connection refused'))]) {
      eventTest('an email whose send $name records ok false, and the button stays', checklist, (tester) async {
        api.failures[_sendEmail] = failure;
        await tap(tester, find.text('Connect a computer'));
        await tap(tester, find.text('Email me the setup link'));
        expect(recorder.only('connect_email_link_sent'), {'ok': false});
        expect(find.text('Email me the setup link'), findsOneWidget);
      });
    }

    eventTest('the sheet opened and closed five times counts five opens and nothing else', checklist, (tester) async {
      for (var i = 0; i < 5; i++) {
        await tap(tester, find.text('Connect a computer'));
        Navigator.of(tester.element(find.text('Email me the setup link'))).pop();
        await settle(tester);
      }
      expect(recorder.count('connect_sheet_opened'), 5);
      expect(recorder.count('setup_checklist_step_click'), 5);
      expect(recorder.count('setup_checklist_shown'), 1);
      expect(recorder.count('connect_email_link_sent'), 0);
    });
  });

  eventTest('the welcome demo card, tapped, records one open', () => const WelcomeDemoCard(), (tester) async {
    await tap(tester, find.text('Tap to see how Vicoa works'));
    expect(find.textContaining('chat '), findsOneWidget);
    expect(recorder.names, ['welcome_demo_opened']);
    expect(recorder.only('welcome_demo_opened'), isEmpty);
  });

  group('connect-a-computer card', () {
    for (final surface in ConnectComputerSurface.values) {
      Widget card() => ConnectComputerWidget(hasSessions: false, surface: surface, docsUrl: 'https://vicoa.ai/docs/start-remote-session');

      eventTest('on ${surface.eventValue}: shown once, then each row it offers', card, (tester) async {
        await tap(tester, find.text('vicoa.ai/download'));
        await tap(tester, find.byIcon(Icons.ios_share_rounded));
        await tap(tester, find.text('View full documentation'));
        // Last: the "copied" toast takes taps for a moment.
        await tap(tester, find.byIcon(Icons.copy_rounded));
        expect(recorder.names, [
          'connect_computer_shown',
          'connect_url_opened',
          'connect_url_shared',
          'connect_docs_opened',
          'connect_url_copied',
        ]);
        for (final (_, props) in recorder.events) {
          expect(props, {'surface': surface.eventValue});
        }
        expect(launcher.launched, ['https://vicoa.ai/download', 'https://vicoa.ai/docs/start-remote-session']);
        expect(share.shared, ['https://vicoa.ai/download']);
      });
    }

    testWidgets('rebuilt by its page, still shown once', (tester) => api.run(() async {
          final rebuild = ValueNotifier(0);
          await pumpRouter(
            tester,
            linkTestRouter(
              tabs: Scaffold(
                body: ValueListenableBuilder<int>(
                  valueListenable: rebuild,
                  builder: (_, n, __) => ConnectComputerWidget(hasSessions: n.isOdd, surface: ConnectComputerSurface.newSession),
                ),
              ),
            ),
          );
          for (var i = 0; i < 4; i++) {
            rebuild.value++;
            await settle(tester);
          }
          expect(recorder.names, ['connect_computer_shown']);
          await tester.pumpWidget(const SizedBox());
        }));

    eventTest(
      'the command row, where a page shows it, records a copy',
      () => const ConnectComputerWidget(hasSessions: true, surface: ConnectComputerSurface.startSession),
      (tester) async {
        await tap(tester, find.byIcon(Icons.copy_rounded));
        expect(recorder.names, ['connect_computer_shown', 'connect_command_copied']);
        expect(recorder.only('connect_command_copied'), {'surface': 'start_session'});
      },
    );
  });
}
