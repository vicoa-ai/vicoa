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

/// [sessions] by the machine they ran on, in [order]: the machine ids as
/// `GET /machines` lists them, which puts the owner's dragged order (made in
/// the web or desktop sidebar) first. A machine missing from [order] (the list
/// not loaded yet) follows the known ones, by id; sessions with no machine
/// come last. Neither a session's activity nor a machine going offline moves a
/// section. Each section keeps the input's order.
List<MachineSessions> sessionsByMachine(List<dynamic> sessions, List<String> order) {
  final byMachine = <String?, List<dynamic>>{};
  for (final session in sessions) {
    byMachine.putIfAbsent(_sessionMachineId(session), () => []).add(session);
  }
  final rank = {for (var i = 0; i < order.length; i++) order[i]: i};
  int place(String? id) => id == null ? order.length + 1 : (rank[id] ?? order.length);
  final ids = byMachine.keys.toList()
    ..sort((a, b) {
      final byPlace = place(a).compareTo(place(b));
      return byPlace != 0 ? byPlace : (a ?? '').compareTo(b ?? '');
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
