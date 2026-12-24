// Spec for the chat composer's view of whether the session's agent is there:
//   - derived from the heartbeats, so the `live_state` the row was fetched with
//     no longer decides once it has gone stale either way;
//   - a session whose agent died offers "send to resume" instead of taking a
//     message nothing will read; one on an offline computer refuses input;
//   - a just-resumed session counts as live before its agent's first beat;
//   - a row still ACTIVE counts as working only while its agent is there.

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/actions/index.dart' as actions;
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';

String ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();

AgentChatModel chat({required String id, required String heartbeat, required String stamped}) => AgentChatModel()
  ..instanceId = id
  ..instanceData = <String, dynamic>{
    'id': id,
    'status': 'ACTIVE',
    'machine_id': 'm1',
    'project': '~/code/app',
    'started_at': ago(const Duration(hours: 1)),
    'last_heartbeat_at': heartbeat,
    'live_state': stamped,
  };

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

  void machineBeat(Duration age) => SessionLiveness.instance.rememberMachines([
        {'machine_id': 'm1', 'last_heartbeat_at': ago(age)},
      ]);

  test('an agent that died after the row was fetched offers resume', () {
    machineBeat(const Duration(seconds: 10));
    final model = chat(id: 'dead', heartbeat: ago(const Duration(minutes: 10)), stamped: 'live');
    expect(model.liveState, kLiveStateAgentStopped);
    expect(model.resumesOnSend, isTrue);
    expect(model.canSendMessages(), isTrue);
    expect(model.isAgentWorking, isFalse);
  });

  test('an agent that came back after the row was fetched takes messages', () {
    machineBeat(const Duration(seconds: 10));
    final model = chat(id: 'back', heartbeat: ago(const Duration(seconds: 5)), stamped: 'agent_stopped');
    expect(model.liveState, kLiveStateLive);
    expect(model.resumesOnSend, isFalse);
    expect(model.canSendMessages(), isTrue);
    expect(model.isAgentWorking, isTrue);
  });

  test('a session on a computer that went offline refuses input', () {
    machineBeat(const Duration(minutes: 10));
    final model = chat(id: 'offline', heartbeat: ago(const Duration(minutes: 10)), stamped: 'live');
    expect(model.liveState, kLiveStateMachineOffline);
    expect(model.canSendMessages(), isFalse);
    expect(model.isAgentWorking, isFalse);
  });

  test('a just-resumed session is live before its agent beats', () {
    machineBeat(const Duration(seconds: 10));
    final model = chat(id: 'resumed', heartbeat: ago(const Duration(minutes: 10)), stamped: 'agent_stopped');
    actions.markResumed('resumed');
    expect(model.liveState, kLiveStateLive);
  });
}
