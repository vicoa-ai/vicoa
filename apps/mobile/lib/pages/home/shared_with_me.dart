// Home's "Shared with me" group: what other people have shared with the
// signed-in user, sub-grouped by project. The mobile twin of the web sidebar's
// `groupSharedWithMe` and `filterSharedGroups` in `lib/shared-with-me.ts`.
//
// Two inputs, kept apart from the user's own list:
//   - sessions from `GET /agent-instances?scope=shared` (Home's own list stays
//     the default scope, so its filters, pins and unread dots never mix
//     someone else's work in with yours);
//   - projects from `GET /projects` whose `owner` is set, i.e. that belong to
//     someone else. A project shared for its tasks only has no sessions to
//     show but still earns a header, since that is how its board is reached.
//
// A session shared on its own (no grant on its project) has no visible project
// to sit under, so those gather under their owner instead.
//
// A shared project the user follows ("Add to sidebar" on web) leaves this
// group, sessions and all, as on web. So do other people's sessions in a
// project the user owns or their team's.

/// One group of "Shared with me". [key] is the project id, or `owner:<id>` for
/// the sessions shared on their own. [label] is the project's name or the
/// owner's; '' when the owner has no name (the header says "Shared sessions").
class SharedGroup {
  const SharedGroup({
    required this.key,
    required this.isProject,
    required this.project,
    required this.owner,
    required this.label,
    required this.instances,
  });

  final String key;
  final bool isProject;
  final Map<String, dynamic>? project;
  final Map<String, dynamic>? owner;
  final String label;
  final List<dynamic> instances;

  /// Whether the project's task board is shared with the user.
  bool get hasBoard => sharedProjectHasBoard(project);

  SharedGroup withInstances(List<dynamic> next) => SharedGroup(
        key: key,
        isProject: isProject,
        project: project,
        owner: owner,
        label: label,
        instances: next,
      );
}

Map<String, dynamic>? _map(dynamic value) => value is Map ? Map<String, dynamic>.from(value) : null;

/// Someone else's project, not archived.
bool isSharedProject(Map project) => project['owner'] is Map && project['is_archived'] != true;

/// A shared project the user follows into their own list. A project of a team
/// they are on is not one: it is in their list because it is their team's.
bool isFollowedSharedProject(Map project) =>
    isSharedProject(project) && project['followed'] == true && project['is_team_member'] != true;

/// Whether the project's grant covers its task board.
bool sharedProjectHasBoard(Map? project) {
  final scopes = project?['scopes'];
  return scopes is List && scopes.contains('tasks');
}

List<SharedGroup> groupSharedWithMe(List<dynamic> instances, Iterable<dynamic> projects) {
  final groups = <SharedGroup>[];
  final byProject = <String, SharedGroup>{};
  // Projects listed as the user's own; their sessions are not shown here.
  final listed = <String>{};
  for (final raw in projects) {
    final project = _map(raw);
    if (project == null) continue;
    final id = project['id']?.toString() ?? '';
    if (id.isEmpty) continue;
    if (project['owner'] is! Map || project['is_team_member'] == true) {
      listed.add(id);
      continue;
    }
    if (!isSharedProject(project)) continue;
    if (isFollowedSharedProject(project)) {
      listed.add(id);
      continue;
    }
    final group = SharedGroup(
      key: id,
      isProject: true,
      project: project,
      owner: _map(project['owner']),
      label: project['name']?.toString() ?? '',
      instances: [],
    );
    byProject[id] = group;
    groups.add(group);
  }

  final byOwner = <String, SharedGroup>{};
  for (final instance in instances) {
    if (instance is! Map) continue;
    final projectId = instance['project_id']?.toString() ?? '';
    if (projectId.isNotEmpty && listed.contains(projectId)) continue;
    final projectGroup = projectId.isEmpty ? null : byProject[projectId];
    if (projectGroup != null) {
      projectGroup.instances.add(instance);
      continue;
    }
    final owner = _map(instance['owner']);
    final ownerId = owner?['id']?.toString() ?? 'unknown';
    final ownerGroup = byOwner.putIfAbsent(
      ownerId,
      () => SharedGroup(
        key: 'owner:$ownerId',
        isProject: false,
        project: null,
        owner: owner,
        label: owner?['name']?.toString().trim() ?? '',
        instances: [],
      ),
    );
    ownerGroup.instances.add(instance);
  }
  return [...groups, ...byOwner.values];
}

/// [groups] with only the sessions that pass [matches] (Home's filters). A
/// project keeps its header when none pass, as the user's own projects stay
/// listed with no session; a group of sessions shared on their own is nothing
/// but those sessions, so it goes once they are all filtered out.
List<SharedGroup> filterSharedGroups(
  List<SharedGroup> groups,
  bool Function(dynamic instance) matches,
) =>
    groups
        .map((group) => group.withInstances(group.instances.where(matches).toList()))
        .where((group) => group.isProject || group.instances.isNotEmpty)
        .toList();
