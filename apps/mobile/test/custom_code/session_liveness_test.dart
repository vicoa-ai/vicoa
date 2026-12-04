// Mirrors apps/web/lib/session-liveness.test.ts (itself a mirror of the
// backend's test_session_liveness.py). The three derivations must agree: a
// client that disagrees with the server about whether a session is alive is
// worse than having no indicator at all.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';

final DateTime now = DateTime.utc(2026, 7, 20, 12);
const String machineId = 'machine-1';

String ago(int seconds) => now.subtract(Duration(seconds: seconds)).toIso8601String();

String state({
  Object? lastHeartbeatAt,
  Object? machine = machineId,
  Object? machineLastHeartbeatAt,
  String status = 'ACTIVE',
  Object? startedAt,
}) =>
    computeLiveState(
      lastHeartbeatAt: lastHeartbeatAt,
      machineId: machine,
      machineLastHeartbeatAt: machineLastHeartbeatAt,
      status: status,
      // Default well past the startup grace so cases opt in to it explicitly.
      startedAt: startedAt ?? ago(9999),
      now: now,
    );

final int online = kLivenessOnlineThreshold.inSeconds;
final int stale = kLivenessStaleThreshold.inSeconds;
final int grace = kLivenessStartupGrace.inSeconds;

void main() {
  group('computeLiveState', () {
    test('a fresh agent on a fresh machine is live', () {
      expect(state(lastHeartbeatAt: ago(10), machineLastHeartbeatAt: ago(10)), kLiveStateLive);
    });

    test('an idle but heartbeating session stays live', () {
      expect(state(lastHeartbeatAt: ago(online - 30), machineLastHeartbeatAt: ago(10)), kLiveStateLive);
    });

    test('a briefly quiet agent is reconnecting, not dead', () {
      expect(state(lastHeartbeatAt: ago(online + 30), machineLastHeartbeatAt: ago(10)), kLiveStateReconnecting);
    });

    test('a long-silent agent on a live machine is stopped', () {
      expect(state(lastHeartbeatAt: ago(stale + 60), machineLastHeartbeatAt: ago(10)), kLiveStateAgentStopped);
    });

    test('an agent that never beat is stopped, not live', () {
      expect(state(lastHeartbeatAt: null, machineLastHeartbeatAt: ago(10)), kLiveStateAgentStopped);
    });

    test('a just-spawned session is not stopped', () {
      expect(
        state(status: 'STARTING', lastHeartbeatAt: null, machineLastHeartbeatAt: ago(5), startedAt: ago(3)),
        kLiveStateLive,
      );
    });

    test('a spawn that hung in STARTING stops being excused', () {
      expect(
        state(status: 'STARTING', lastHeartbeatAt: null, machineLastHeartbeatAt: ago(5), startedAt: ago(grace + 60)),
        kLiveStateAgentStopped,
      );
    });

    test('the grace is not re-applied after a session has beaten once', () {
      expect(
        state(lastHeartbeatAt: ago(600), machineLastHeartbeatAt: ago(5), startedAt: ago(5)),
        kLiveStateAgentStopped,
      );
    });

    test('an offline machine explains the silence before the agent is blamed', () {
      expect(state(lastHeartbeatAt: ago(600), machineLastHeartbeatAt: ago(600)), kLiveStateMachineOffline);
    });

    test('a legacy row without a machine is unknown', () {
      expect(state(lastHeartbeatAt: null, machine: null), kLiveStateUnknown);
    });

    test('a fresh agent heartbeat wins over missing machine linkage', () {
      expect(state(lastHeartbeatAt: ago(5), machine: null), kLiveStateLive);
    });

    test('an unparseable timestamp is not treated as fresh', () {
      expect(state(lastHeartbeatAt: 'not-a-date', machineLastHeartbeatAt: ago(10)), kLiveStateAgentStopped);
    });
  });

  group('resolveLiveState', () {
    test('derives fully when the machine is known', () {
      expect(
        resolveLiveState({'last_heartbeat_at': ago(600), 'machine_id': machineId}, {'last_heartbeat_at': ago(600)}, now: now),
        kLiveStateMachineOffline,
      );
    });

    test('a "live" snapshot decays once the heartbeat stops', () {
      // The Home bug: the row said "live" when it was fetched, and nothing
      // the server sends afterwards says otherwise.
      final row = {
        'status': 'ACTIVE',
        'last_heartbeat_at': ago(stale + 60),
        'machine_id': machineId,
        'started_at': ago(9999),
        'live_state': 'live',
      };
      expect(resolveLiveState(row, {'last_heartbeat_at': ago(5)}, now: now), kLiveStateAgentStopped);
      expect(resolveLiveState(row, {'last_heartbeat_at': ago(stale)}, now: now), kLiveStateMachineOffline);
    });

    test('a "stopped" snapshot comes back once the heartbeat resumes', () {
      final row = {
        'status': 'ACTIVE',
        'last_heartbeat_at': ago(5),
        'machine_id': machineId,
        'started_at': ago(9999),
        'live_state': 'agent_stopped',
      };
      expect(resolveLiveState(row, {'last_heartbeat_at': ago(5)}, now: now), kLiveStateLive);
    });

    test('proves liveness from the session heartbeat without the machine', () {
      expect(resolveLiveState({'last_heartbeat_at': ago(5), 'machine_id': machineId}, null, now: now), kLiveStateLive);
    });

    test("falls back to the server's verdict when the machine is unknown", () {
      expect(
        resolveLiveState(
          {'last_heartbeat_at': ago(600), 'machine_id': machineId, 'live_state': 'machine_offline'},
          null,
          now: now,
        ),
        kLiveStateMachineOffline,
      );
    });

    test('stays silent when neither a heartbeat nor a verdict exists', () {
      expect(resolveLiveState({'last_heartbeat_at': null, 'machine_id': machineId}, null, now: now), kLiveStateUnknown);
    });

    test('handles a missing instance', () {
      expect(resolveLiveState(null, null, now: now), kLiveStateUnknown);
    });

    const owner = {'type': 'user', 'id': 'ada', 'name': 'Ada'};

    test("takes the server's verdict for someone else's machine-less session", () {
      expect(
        resolveLiveState(
          {'last_heartbeat_at': ago(600), 'machine_id': null, 'owner': owner, 'live_state': 'agent_stopped'},
          null,
          now: now,
        ),
        kLiveStateAgentStopped,
      );
    });

    test('does not trust a "live" verdict the heartbeat no longer backs', () {
      expect(
        resolveLiveState(
          {'last_heartbeat_at': ago(600), 'machine_id': null, 'owner': owner, 'live_state': 'live'},
          null,
          now: now,
        ),
        kLiveStateUnknown,
      );
    });

    test("keeps one's own machine-less rows neutral", () {
      expect(
        resolveLiveState({'last_heartbeat_at': ago(600), 'machine_id': null, 'live_state': 'agent_stopped'}, null, now: now),
        kLiveStateUnknown,
      );
    });

    test('does not block a session that is still starting', () {
      expect(
        resolveLiveState(
          {'status': 'STARTING', 'last_heartbeat_at': null, 'machine_id': machineId, 'started_at': ago(3)},
          null,
          now: now,
        ),
        kLiveStateLive,
      );
    });
  });

  group('SessionLiveness', () {
    final liveness = SessionLiveness.instance;
    setUp(liveness.reset);
    tearDown(liveness.reset);

    // A row the server last saw beating 20 minutes ago, cached then.
    final cachedAt = DateTime.now().toUtc().subtract(const Duration(minutes: 20));
    final row = {
      'status': 'ACTIVE',
      'machine_id': machineId,
      'started_at': cachedAt.subtract(const Duration(hours: 1)).toIso8601String(),
      'last_heartbeat_at': cachedAt.subtract(const Duration(seconds: 10)).toIso8601String(),
    };
    void rememberMachineBeatAt(DateTime at) => liveness.rememberMachines([
          {'machine_id': machineId, 'last_heartbeat_at': at.toIso8601String()},
        ]);

    test('rows from a cache are judged as of when it was written', () {
      // Cold start: without this every running session flashes as stopped
      // until the refetch lands.
      rememberMachineBeatAt(cachedAt);
      liveness.seedFromCache(cachedAt);
      expect(liveness.liveStateOf(row), kLiveStateLive);
    });

    test('a socket that came back is not current until the list is refetched', () {
      rememberMachineBeatAt(cachedAt);
      liveness.seedFromCache(cachedAt);
      liveness.socketUp();
      expect(liveness.isCurrent, isFalse);
      expect(liveness.liveStateOf(row), kLiveStateLive);
      liveness.listSynced();
      expect(liveness.isCurrent, isTrue);
      // Current now, and the row says the agent went quiet 20 minutes ago.
      expect(liveness.liveStateOf(row), kLiveStateMachineOffline);
      rememberMachineBeatAt(DateTime.now().toUtc());
      expect(liveness.liveStateOf(row), kLiveStateAgentStopped);
    });

    test('a dropped socket freezes the clock where the rows stopped being current', () {
      liveness.socketUp();
      liveness.listSynced();
      liveness.socketDown();
      expect(liveness.isCurrent, isFalse);
      final frozen = liveness.asOf;
      expect(DateTime.now().difference(frozen).inSeconds, lessThan(2));
    });

    test('a fetch without the socket is current as of that fetch only', () {
      liveness.seedFromCache(cachedAt);
      liveness.listSynced();
      expect(liveness.isCurrent, isFalse);
      expect(DateTime.now().difference(liveness.asOf).inSeconds, lessThan(2));
    });

    test('finds a machine by either id key', () {
      liveness.rememberMachines([
        {'id': 'ws-shape', 'last_heartbeat_at': null},
        {'machine_id': 'rest-shape', 'last_heartbeat_at': null},
      ]);
      expect(liveness.machineFor('ws-shape'), isNotNull);
      expect(liveness.machineFor('rest-shape'), isNotNull);
      expect(liveness.machineFor(null), isNull);
      expect(liveness.machineFor(''), isNull);
    });
  });
}
