// Spec for the session liveness Home renders:
//   - it is derived from the row's heartbeat and its machine's, so a session
//     whose agent died or whose machine slept stops showing as live even
//     though the row still carries the "live" it was fetched with;
//   - without the machine, a fresh heartbeat still proves the session live and
//     anything else defers to the server's verdict.

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/pages/home/home_model.dart';

String ago(Duration d) => DateTime.now().toUtc().subtract(d).toIso8601String();

Map<String, dynamic> session({required String heartbeat, String liveState = 'live'}) => {
      'id': 's1',
      'status': 'ACTIVE',
      'machine_id': 'm1',
      'started_at': ago(const Duration(hours: 1)),
      'last_heartbeat_at': heartbeat,
      'live_state': liveState,
    };

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState().prefs = await SharedPreferences.getInstance();
    SessionLiveness.instance.reset();
    // As after the first refetch over a live socket: rows are current.
    SessionLiveness.instance
      ..socketUp()
      ..listSynced();
  });
  tearDown(SessionLiveness.instance.reset);

  test('a session whose agent went quiet no longer reads as live', () {
    final model = HomeModel()
      ..machines = [
        {'machine_id': 'm1', 'last_heartbeat_at': ago(const Duration(seconds: 10))},
      ];
    expect(model.liveStateFor(session(heartbeat: ago(const Duration(minutes: 10)))), kLiveStateAgentStopped);
    expect(model.liveStateFor(session(heartbeat: ago(const Duration(minutes: 2)))), kLiveStateReconnecting);
    expect(model.liveStateFor(session(heartbeat: ago(const Duration(seconds: 20)))), kLiveStateLive);
  });

  test('a session on a machine that went offline reads as such', () {
    final model = HomeModel()
      ..machines = [
        {'machine_id': 'm1', 'last_heartbeat_at': ago(const Duration(minutes: 10))},
      ];
    expect(model.liveStateFor(session(heartbeat: ago(const Duration(minutes: 10)))), kLiveStateMachineOffline);
  });

  test('follows a machine row merged from the socket', () {
    final model = HomeModel()
      ..machines = [
        {'machine_id': 'm1', 'last_heartbeat_at': ago(const Duration(minutes: 10))},
      ];
    final row = session(heartbeat: ago(const Duration(minutes: 10)));
    expect(model.liveStateFor(row), kLiveStateMachineOffline);
    // A new list (as the socket merge produces) re-indexes the machines.
    model.machines = [
      {'id': 'm1', 'last_heartbeat_at': ago(const Duration(seconds: 5))},
    ];
    expect(model.liveStateFor(row), kLiveStateAgentStopped);
  });

  test("without the machine, defers to the server's verdict unless the heartbeat is fresh", () {
    final model = HomeModel();
    expect(model.liveStateFor(session(heartbeat: ago(const Duration(seconds: 5)), liveState: 'agent_stopped')), kLiveStateLive);
    expect(model.liveStateFor(session(heartbeat: ago(const Duration(minutes: 10)), liveState: 'machine_offline')), kLiveStateMachineOffline);
  });

  test('before the first refetch, a cached row is judged as of the cache', () {
    SessionLiveness.instance.reset();
    final cachedAt = DateTime.now().toUtc().subtract(const Duration(minutes: 30));
    SessionLiveness.instance.seedFromCache(cachedAt);
    final model = HomeModel()
      ..machines = [
        {'machine_id': 'm1', 'last_heartbeat_at': cachedAt.toIso8601String()},
      ];
    expect(model.liveStateFor(session(heartbeat: cachedAt.subtract(const Duration(seconds: 15)).toIso8601String())), kLiveStateLive);
  });
}
