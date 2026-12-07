// Spec for the chat page's composer on a session someone shared:
//   - the owner and a writer (access_level WRITE) get the composer;
//   - a reader gets a line saying the session is view-only, no composer, and
//     nothing they could send;
//   - a row opened from "Shared with me" before its details load carries its
//     owner but no `is_owner`: no composer until the details say WRITE;
//   - a row with neither (an older backend) reads as the user's own.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';
import 'package:vicoa/pages/agent_chat/components/read_only_composer.dart';

const ada = {'type': 'user', 'id': 'ada', 'name': 'Ada'};
const readOnlyLine = 'You can view this session. Only its owner and editors can send messages.';

AgentChatModel chat(Map<String, dynamic> fields) => AgentChatModel()
  ..instanceId = 's1'
  ..instanceData = <String, dynamic>{
    'id': 's1',
    'status': 'AWAITING_INPUT',
    'started_at': DateTime.now().toUtc().toIso8601String(),
    'last_heartbeat_at': DateTime.now().toUtc().toIso8601String(),
    'live_state': 'live',
    ...fields,
  };

Future<void> pumpSlot(WidgetTester tester, AgentChatModel model, {Locale locale = const Locale('en')}) {
  return tester.pumpWidget(MaterialApp(
    locale: locale,
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: Scaffold(
      body: ChatComposerSlot(
        canPrompt: model.canPrompt,
        composer: (_) => const Text('composer'),
      ),
    ),
  ));
}

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
    SessionLiveness.instance
      ..reset()
      ..socketUp()
      ..listSynced();
  });
  tearDown(SessionLiveness.instance.reset);

  testWidgets('a session shared for reading has no composer and says so', (tester) async {
    final model = chat({'is_owner': false, 'access_level': 'READ', 'owner': ada});
    expect(model.canPrompt, isFalse);
    expect(model.canSendMessages(), isFalse);
    await pumpSlot(tester, model);
    expect(find.text('composer'), findsNothing);
    expect(find.text(readOnlyLine), findsOneWidget);
  });

  testWidgets('a session shared for writing has the composer', (tester) async {
    final model = chat({'is_owner': false, 'access_level': 'WRITE', 'owner': ada});
    expect(model.canPrompt, isTrue);
    expect(model.canSendMessages(), isTrue);
    await pumpSlot(tester, model);
    expect(find.text('composer'), findsOneWidget);
    expect(find.text(readOnlyLine), findsNothing);
  });

  testWidgets("the owner's own session has the composer", (tester) async {
    final model = chat({'is_owner': true, 'access_level': 'WRITE'});
    expect(model.canPrompt, isTrue);
    await pumpSlot(tester, model);
    expect(find.text('composer'), findsOneWidget);
  });

  testWidgets('a shared row opened before its details load has no composer yet', (tester) async {
    // What Home hands the page from "Shared with me": the owner, no is_owner.
    final model = chat({'owner': ada, 'viewer_role': 'viewer'});
    expect(model.isSessionOwner, isFalse);
    expect(model.canPrompt, isFalse);
    expect(model.referencesEnabled, isFalse);
    await pumpSlot(tester, model);
    expect(find.text('composer'), findsNothing);
  });

  testWidgets('a row with neither is_owner nor owner reads as your own', (tester) async {
    final model = chat({});
    expect(model.isSessionOwner, isTrue);
    expect(model.canPrompt, isTrue);
    await pumpSlot(tester, model);
    expect(find.text('composer'), findsOneWidget);
  });

  testWidgets('the read-only line is translated', (tester) async {
    final model = chat({'is_owner': false, 'access_level': 'READ', 'owner': ada});
    await pumpSlot(tester, model, locale: const Locale('zh'));
    expect(find.text('你可以查看这个会话。只有它的所有者和编辑者可以发送消息。'), findsOneWidget);
  });
}
