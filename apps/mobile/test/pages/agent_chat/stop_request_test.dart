import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/posthog_recorder.dart';

const _send = 'POST /api/v1/agent-instances/s1/messages';

AgentChatModel _working() => AgentChatModel()
  ..instanceId = 's1'
  ..instanceData = <String, dynamic>{'id': 's1', 'status': 'ACTIVE'};

void main() {
  setUpAll(signInForTests);

  final posthog = PostHogRecorder();
  late FakeVicoaApi api;
  setUp(() {
    posthog.start();
    api = FakeVicoaApi()..responses[_send] = {'id': 'm1'};
  });
  tearDown(posthog.stop);

  Future<StopResult?> stop(WidgetTester tester, {required Duration after}) async {
    StopResult? result;
    await api.run(() async {
      _working().sendInterrupt().then((r) => result = r);
      await tester.pump(after);
    });
    return result;
  }

  testWidgets('answers as soon as the turn ends', (tester) async {
    final model = _working();
    StopResult? result;
    await api.run(() async {
      model.sendInterrupt().then((r) => result = r);
      await tester.pump(const Duration(seconds: 1));
      expect(result, isNull);
      model.instanceData!['status'] = 'AWAITING_INPUT';
      await tester.pump(const Duration(seconds: 1));
    });
    expect(result, StopResult.stopped);
  });

  testWidgets('gives up on an agent that never answers', (tester) async {
    expect(
      await stop(tester, after: AgentChatModel.stopAnswerTimeout + const Duration(seconds: 1)),
      StopResult.unanswered,
    );
  });

  testWidgets('a repeat press sends again and leaves the answer to the first', (tester) async {
    final model = _working();
    final results = <StopResult?>[];
    await api.run(() async {
      model.sendInterrupt().then(results.add);
      await tester.pump(const Duration(seconds: 1));
      model.sendInterrupt().then(results.add);
      await tester.pump(AgentChatModel.stopAnswerTimeout);
    });
    expect(results, [null, StopResult.unanswered]);
  });

  testWidgets('says so when the Stop could not be sent', (tester) async {
    api.failures[_send] = 500;
    expect(await stop(tester, after: const Duration(seconds: 1)), StopResult.notSent);
  });
}
