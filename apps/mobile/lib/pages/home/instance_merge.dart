// How Home folds a fresh copy of a session row (a REST page, the shared
// cache) into the one already on screen without stepping back in time.
//
// A list fetch reads its rows some time before its response lands, and the
// socket keeps delivering in between. Whatever the socket delivered in that
// window is newer than the snapshot, and it will not be sent again (the
// update tracker has already taken that `updated_at`), so the snapshot must
// not overwrite it.

DateTime? _time(dynamic value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;

/// Whether timestamp [a] is strictly later than [b]. Compared as instants,
/// not strings: the same moment can be written with or without fractional
/// seconds, which sorts wrongly as text.
bool isLaterTimestamp(dynamic a, dynamic b) {
  final at = _time(a);
  if (at == null) return false;
  final bt = _time(b);
  return bt == null || at.isAfter(bt);
}

/// [incoming] with the fields that only ever move forward taken from
/// [previous] where it is ahead: the newest message (and its preview) and the
/// last heartbeat. Returns [incoming] itself when nothing needs carrying.
Map<String, dynamic> keepNewerProgress(Map<String, dynamic> incoming, Map<dynamic, dynamic>? previous) {
  if (previous == null) return incoming;
  final carryMessage = isLaterTimestamp(previous['latest_message_at'], incoming['latest_message_at']);
  final carryHeartbeat = isLaterTimestamp(previous['last_heartbeat_at'], incoming['last_heartbeat_at']);
  if (!carryMessage && !carryHeartbeat) return incoming;
  return {
    ...incoming,
    if (carryMessage) ...{
      'latest_message_at': previous['latest_message_at'],
      'latest_message': previous['latest_message'],
    },
    if (carryHeartbeat) 'last_heartbeat_at': previous['last_heartbeat_at'],
  };
}

/// [rows] with each one's forward-only fields reconciled against the row of
/// the same id in [current] (see [keepNewerProgress]), and with the socket
/// [patches] that landed while [rows] was being fetched laid back over them.
/// A row that is not a map, or has no id, passes through unchanged.
List<dynamic> reconcileRows(
  List<dynamic> rows,
  List<dynamic> current, {
  Map<String, Map<String, dynamic>> patches = const {},
}) {
  final byId = <String, Map<dynamic, dynamic>>{
    for (final row in current)
      if (row is Map && row['id'] != null) row['id'].toString(): row,
  };
  return [
    for (final row in rows)
      if (row is Map && row['id'] != null)
        _reconcile(Map<String, dynamic>.from(row), byId[row['id'].toString()], patches[row['id'].toString()])
      else
        row,
  ];
}

Map<String, dynamic> _reconcile(Map<String, dynamic> row, Map<dynamic, dynamic>? previous, Map<String, dynamic>? patch) {
  // The patch wins on every field but the forward-only ones, which keep
  // whichever of the snapshot and the patch is ahead.
  final patched = patch == null ? row : keepNewerProgress(<String, dynamic>{...row, ...patch}, row);
  return keepNewerProgress(patched, previous);
}
