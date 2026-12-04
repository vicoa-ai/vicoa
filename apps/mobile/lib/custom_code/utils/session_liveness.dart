/// Derived session liveness: the Dart twin of the web's
/// `apps/web/lib/session-liveness.ts` and the backend's
/// `shared/database/liveness.py`. Keep the three in step; the thresholds and
/// the branch order are load-bearing.
///
/// The session list's `live_state` is the server's verdict at the moment it
/// read the row. Liveness is a function of elapsed time, and a session that
/// goes quiet sends nothing more, so that verdict never changes on its own: a
/// crashed agent or a laptop that went to sleep kept its "working" spinner on
/// Home until the next full reload. Re-deriving it on a clock from the raw
/// heartbeats, which keep arriving over the socket while they advance, lets a
/// row decay on time.
library;

/// Liveness states the backend derives. Derived at read time from the
/// instance + machine heartbeats, never stored.
const String kLiveStateLive = 'live';
const String kLiveStateReconnecting = 'reconnecting';
const String kLiveStateAgentStopped = 'agent_stopped';
const String kLiveStateMachineOffline = 'machine_offline';
const String kLiveStateUnknown = 'unknown';

/// Agents and daemons heartbeat every 30s, so allow ~3 missed beats.
const Duration kLivenessOnlineThreshold = Duration(seconds: 90);

/// Past this, a quiet agent is treated as gone rather than reconnecting.
const Duration kLivenessStaleThreshold = Duration(seconds: 300);

/// A freshly spawned session hasn't heartbeated yet; until this long after
/// `started_at`, silence means "starting", not "dead".
const Duration kLivenessStartupGrace = Duration(seconds: 120);

DateTime? _parse(dynamic value) {
  if (value is DateTime) return value;
  if (value is String && value.isNotEmpty) return DateTime.tryParse(value);
  return null;
}

Duration? _age(dynamic timestamp, DateTime now) {
  final parsed = _parse(timestamp);
  return parsed == null ? null : now.toUtc().difference(parsed.toUtc());
}

bool _present(dynamic value) => value != null && value.toString().isNotEmpty;

/// Whether a heartbeat is recent enough to count as alive.
bool isHeartbeatFresh(dynamic timestamp, {DateTime? now}) {
  final age = _age(timestamp, now ?? DateTime.now());
  return age != null && age < kLivenessOnlineThreshold;
}

/// Whether the session is still coming up and simply hasn't beaten yet.
/// Bounded by `started_at` rather than by the `STARTING` status, because a
/// spawn that hung leaves the row stuck in `STARTING` forever.
bool _isStartingUp(dynamic status, dynamic lastHeartbeatAt, dynamic startedAt, DateTime now) {
  // Once a session has beaten even once, later silence is real.
  if (_present(lastHeartbeatAt)) return false;
  final age = _age(startedAt, now);
  if (age == null) return status == 'STARTING';
  return age < kLivenessStartupGrace;
}

/// Derive a session's live state from its heartbeats. Ordering mirrors the
/// backend: a session still starting is live; a fresh agent beat is proof of
/// life; otherwise an unreachable host explains the silence before the agent
/// is blamed.
String computeLiveState({
  dynamic lastHeartbeatAt,
  dynamic machineId,
  dynamic machineLastHeartbeatAt,
  dynamic status,
  dynamic startedAt,
  DateTime? now,
}) {
  final at = now ?? DateTime.now();
  final age = _age(lastHeartbeatAt, at);
  if (_isStartingUp(status, lastHeartbeatAt, startedAt, at)) return kLiveStateLive;
  if (age != null && age < kLivenessOnlineThreshold) return kLiveStateLive;
  if (_present(machineId) && !isHeartbeatFresh(machineLastHeartbeatAt, now: at)) {
    return kLiveStateMachineOffline;
  }
  // Legacy row with no machine, still non-terminal: silence is unexplained,
  // not damning. Keeps the pre-machine_id backlog from rendering as errors.
  if (!_present(machineId)) return kLiveStateUnknown;
  if (age != null && age < kLivenessStaleThreshold) return kLiveStateReconnecting;
  return kLiveStateAgentStopped;
}

/// Live state for a session row, tolerating a caller that doesn't have its
/// machine. With the machine the answer is derived in full; without it a
/// session can still be proven alive from its own heartbeat, and otherwise
/// the server's snapshot (`live_state`) stands rather than a guess.
String resolveLiveState(Map<dynamic, dynamic>? instance, Map<dynamic, dynamic>? machine, {DateTime? now}) {
  if (instance == null) return kLiveStateUnknown;
  final at = now ?? DateTime.now();
  final lastHeartbeatAt = instance['last_heartbeat_at'];
  final machineId = instance['machine_id'];
  final status = instance['status'];
  final startedAt = instance['started_at'];

  if (machine != null) {
    return computeLiveState(
      lastHeartbeatAt: lastHeartbeatAt,
      machineId: machineId,
      machineLastHeartbeatAt: machine['last_heartbeat_at'],
      status: status,
      startedAt: startedAt,
      now: at,
    );
  }

  if (_isStartingUp(status, lastHeartbeatAt, startedAt, at)) return kLiveStateLive;
  if (isHeartbeatFresh(lastHeartbeatAt, now: at)) return kLiveStateLive;
  final verdict = instance['live_state']?.toString();
  if (!_present(machineId)) {
    // Someone else's session arrives without its machine (the grantee view),
    // so the server's verdict is the only one; but a "live" the heartbeat no
    // longer backs is a snapshot that went stale. One's own machine-less rows
    // are legacy sessions: neutral, always.
    if (instance['owner'] == null) return kLiveStateUnknown;
    return verdict != null && verdict != kLiveStateLive ? verdict : kLiveStateUnknown;
  }
  // Host unknown to this view: defer to the server's snapshot.
  return verdict ?? kLiveStateUnknown;
}

/// What the app knows about liveness, shared by every screen that shows it:
/// the machines' heartbeats (Home keeps them fresh; the chat page, opened on
/// top of Home, reads them) and the moment the session rows were current.
class SessionLiveness {
  SessionLiveness._();

  static final SessionLiveness instance = SessionLiveness._();

  bool _socketUp = false;
  bool _syncedSinceUp = false;
  DateTime? _frozenAt;
  Map<String, Map<dynamic, dynamic>> _machinesById = const {};

  /// Whether the rows are current: the socket is up and the session list has
  /// been refetched since it came up, so nothing it missed is still missing.
  bool get isCurrent => _socketUp && _syncedSinceUp;

  /// The moment liveness is judged at. While the rows are current that is
  /// now; otherwise it is the last moment they were. Judged against the wall
  /// clock, rows that are merely old would read as dead: on a cold start from
  /// cache, or on a resume before its refetch lands, every running session
  /// would flash as stopped.
  DateTime get asOf => isCurrent ? DateTime.now() : (_frozenAt ?? DateTime.now());

  /// The rows on screen came from a cache written at [cachedAt].
  void seedFromCache(DateTime? cachedAt) {
    if (!isCurrent && _frozenAt == null) _frozenAt = cachedAt;
  }

  /// The socket finished its handshake; the rows stay as old as they were
  /// until the list is refetched.
  void socketUp() {
    _socketUp = true;
    _syncedSinceUp = false;
  }

  /// The socket dropped (or was closed for the background): from here on
  /// nothing arrives, so the rows stop being current at this moment.
  void socketDown() {
    if (isCurrent) _frozenAt = DateTime.now();
    _socketUp = false;
    _syncedSinceUp = false;
  }

  /// The session list was just fetched. With the socket up the rows are now
  /// current; without it they are current as of this moment only.
  void listSynced() {
    if (_socketUp) {
      _syncedSinceUp = true;
    } else {
      _frozenAt = DateTime.now();
    }
  }

  /// The user's machines, as Home last fetched or merged them.
  void rememberMachines(List<dynamic> machines) {
    _machinesById = {
      for (final m in machines)
        if (m is Map && (m['machine_id'] ?? m['id']) != null) (m['machine_id'] ?? m['id']).toString(): m,
    };
  }

  Map<dynamic, dynamic>? machineFor(dynamic machineId) {
    final id = machineId?.toString();
    return id == null || id.isEmpty ? null : _machinesById[id];
  }

  /// [instance]'s liveness, judged at [asOf] with its machine when known.
  String liveStateOf(Map<dynamic, dynamic> instance) =>
      resolveLiveState(instance, machineFor(instance['machine_id']), now: asOf);

  /// Forget everything (tests).
  void reset() {
    _socketUp = false;
    _syncedSinceUp = false;
    _frozenAt = null;
    _machinesById = const {};
  }
}
