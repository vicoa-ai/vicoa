// The Home list's Machines view: one section per machine the sessions ran on,
// the mobile twin of the web sidebar's `sessionsByMachine` in
// `session-grouping.ts`.

import 'project_groups.dart';

/// One machine's sessions in the Machines view. [machineId] is null for the
/// sessions that carry no machine.
class MachineSessions {
  const MachineSessions({required this.machineId, required this.sessions});

  final String? machineId;
  final List<dynamic> sessions;
}

String? _sessionMachineId(dynamic session) {
  if (session is! Map) return null;
  final id = session['machine_id']?.toString() ?? '';
  return id.isEmpty ? null : id;
}

/// Whether [sessions] ran on two or more machines: only then is there
/// anything to divide, so only then is the Machines view offered.
bool sessionsSpanMachines(Iterable<dynamic> sessions) {
  String? seen;
  for (final session in sessions) {
    final id = _sessionMachineId(session);
    if (id == null) continue;
    if (seen == null) {
      seen = id;
    } else if (id != seen) {
      return true;
    }
  }
  return false;
}

/// [sessions] (newest first) by the machine they ran on: the online machines,
/// then the offline ones, each by its newest session; sessions with no machine
/// last. Each section keeps the input's order.
List<MachineSessions> sessionsByMachine(List<dynamic> sessions, bool Function(String machineId) isOnline) {
  // A LinkedHashMap: first appearance is the newest session, so insertion
  // order is the "by newest" order within a rank.
  final byMachine = <String?, List<dynamic>>{};
  for (final session in sessions) {
    byMachine.putIfAbsent(_sessionMachineId(session), () => []).add(session);
  }
  int rank(String? id) => id == null ? 2 : (isOnline(id) ? 0 : 1);
  final ids = byMachine.keys.toList();
  final order = {for (var i = 0; i < ids.length; i++) ids[i]: i};
  ids.sort((a, b) {
    final byRank = rank(a).compareTo(rank(b));
    return byRank != 0 ? byRank : order[a]!.compareTo(order[b]!);
  });
  return [for (final id in ids) MachineSessions(machineId: id, sessions: byMachine[id]!)];
}

/// A machine's part of Home in the Machines view, its sessions grouped the way
/// the list is. [key] (`machine:<id>`) is what its fold is remembered under,
/// and scopes the folds of the groups in it.
class HomeMachineSection {
  const HomeMachineSection({
    required this.key,
    required this.label,
    required this.offline,
    required this.groups,
  });

  final String key;
  final String label;
  final bool offline;
  final List<SessionGroup> groups;
}
