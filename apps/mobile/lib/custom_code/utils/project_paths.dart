// Pure path helpers behind the project-first new-session picker
// (plans/todos/project-first-picker-and-sidebar.md §6). Mirrors the web's
// `lib/project-paths.ts`.
//
// The new-session directory is any folder inside a project — its root or a
// subfolder — and never a worktree path. These helpers resolve such a folder
// to the DB project it belongs to (longest linked-directory prefix on the
// selected machine), split off the part below the root, and carry that part
// into a worktree at spawn.

import 'machine_utils.dart' as machine_utils;

/// Trailing slashes dropped (the root `/` kept), `~` expanded when the home
/// dir is known — the one form every comparison below is made in.
String canonicalPath(String path, String? homeDir) {
  var p = path.trim();
  if (p.startsWith('~') && homeDir != null && homeDir.isNotEmpty) {
    var h = homeDir.trim();
    while (h.length > 1 && h.endsWith('/')) {
      h = h.substring(0, h.length - 1);
    }
    p = '$h${p.substring(1)}';
  }
  while (p.length > 1 && p.endsWith('/')) {
    p = p.substring(0, p.length - 1);
  }
  return p;
}

/// [path] with a leading [homeDir] written as `~`, trailing slashes dropped —
/// the form wrappers report folders in and links are stored in, so a folder
/// picked as `/Users/nick/app` reads like the rest. As is outside the home, or
/// when the home is unknown.
String tildePath(String path, String? homeDir) {
  final trimmed = canonicalPath(path, null);
  if (homeDir == null || homeDir.isEmpty) return trimmed;
  final below = relativeSubpath(trimmed, homeDir, homeDir);
  if (below == null) return trimmed;
  return below.isEmpty ? '~' : '~/$below';
}

/// The part of a `~/…` path below the home (`''` for `~` itself), or null for
/// a path outside it — where the folder browser opens, since it lists from `~`.
String? homeRelative(String path) {
  var p = path.trim();
  while (p.length > 1 && p.endsWith('/')) {
    p = p.substring(0, p.length - 1);
  }
  if (p == '~') return '';
  if (p.startsWith('~/')) return p.substring(2);
  return null;
}

/// Last path segment — the folder's own name.
String pathBasename(String path) {
  final parts = path.split('/').where((s) => s.isNotEmpty).toList();
  return parts.isEmpty ? path : parts.last;
}

/// The part of [directory] below [root]: `''` when they are the same folder,
/// `apps/web` for `<root>/apps/web`, `null` when [directory] is not inside
/// [root] at all. Compared on a path boundary (`/a/b` is not inside `/a/bc`).
String? relativeSubpath(String directory, String root, String? homeDir) {
  final dir = canonicalPath(directory, homeDir);
  final base = canonicalPath(root, homeDir);
  if (dir == base) return '';
  final prefix = base == '/' ? '/' : '$base/';
  if (!dir.startsWith(prefix)) return null;
  return dir.substring(prefix.length);
}

/// [base] + [subpath], with no doubled or dangling slashes.
String joinSubpath(String base, String subpath) {
  var b = base;
  while (b.length > 1 && b.endsWith('/')) {
    b = b.substring(0, b.length - 1);
  }
  var s = subpath;
  while (s.startsWith('/')) {
    s = s.substring(1);
  }
  if (s.isEmpty) return b;
  return b == '/' ? '/$s' : '$b/$s';
}

/// The project a folder belongs to on a machine, with the linked root and the
/// folder's part below it.
class ProjectDirectoryMatch {
  const ProjectDirectoryMatch({
    required this.project,
    required this.root,
    required this.subpath,
  });

  /// The raw project map from `GET /api/v1/projects`.
  final Map<String, dynamic> project;

  /// The project's linked folder on this machine, as stored.
  final String root;

  /// [directory] below [root] (`''` when it is the root itself).
  final String subpath;

  String get projectId => project['id']?.toString() ?? '';
  String get projectName => project['name']?.toString() ?? '';
}

List<Map<String, dynamic>> _directoriesOf(dynamic project) {
  if (project is! Map) return const [];
  final raw = project['directories'];
  if (raw is! List) return const [];
  return raw.whereType<Map>().map((d) => Map<String, dynamic>.from(d)).toList();
}

/// [project]'s folder on [machineId], as stored, or null when it isn't set up
/// there.
String? projectFolderOn(dynamic project, String? machineId) {
  if (machineId == null || machineId.isEmpty) return null;
  for (final link in _directoriesOf(project)) {
    if (link['machine_id']?.toString() != machineId) continue;
    final path = link['local_path']?.toString() ?? '';
    if (path.isNotEmpty) return path;
  }
  return null;
}

/// Whether the backend files the user's own sessions into [project]: their
/// own projects and their team's always, a project someone else shared with
/// them only once they follow it ("Add to sidebar"). Mirrors the session
/// matcher, so the picker never shows a project the session would not land
/// in. Same rule as the web's `takesMySessions`.
bool takesMySessions(Map project) {
  return project['owner'] == null ||
      project['is_team_member'] == true ||
      project['followed'] == true;
}

/// The project [directory] belongs to on [machineId]: the project whose
/// linked folder on that machine is the longest prefix of [directory].
/// `null` when no project claims it — a freshly typed folder; the backend
/// mints a project for it on the first spawn.
ProjectDirectoryMatch? resolveProjectForDirectory(
  String directory,
  String? machineId,
  List<dynamic> projects,
  String? homeDir,
) {
  if (directory.trim().isEmpty || machineId == null || machineId.isEmpty) {
    return null;
  }
  ProjectDirectoryMatch? best;
  for (final project in projects) {
    if (project is! Map || !takesMySessions(project)) continue;
    for (final link in _directoriesOf(project)) {
      if (link['machine_id']?.toString() != machineId) continue;
      final localPath = link['local_path']?.toString() ?? '';
      if (localPath.isEmpty) continue;
      final subpath = relativeSubpath(directory, localPath, homeDir);
      if (subpath == null) continue;
      if (best == null || localPath.length > best.root.length) {
        best = ProjectDirectoryMatch(
          project: Map<String, dynamic>.from(project),
          root: localPath,
          subpath: subpath,
        );
      }
    }
  }
  return best;
}

/// One picker row: a project linked to a folder on the selected machine.
class ProjectPickerEntry {
  const ProjectPickerEntry({required this.project, required this.path});
  final Map<String, dynamic> project;
  final String path;

  String get id => project['id']?.toString() ?? '';
  String get name => project['name']?.toString() ?? '';
}

/// The projects linked to a folder on [machineId], newest activity first
/// (the picker's list), each with that folder. Archived projects are left out.
List<ProjectPickerEntry> projectsOnMachine(
  List<dynamic> projects,
  String? machineId,
) {
  if (machineId == null || machineId.isEmpty) return const [];
  final rows = <ProjectPickerEntry>[];
  for (final project in projects) {
    if (project is! Map || !takesMySessions(project)) continue;
    if (project['is_archived'] == true) continue;
    for (final link in _directoriesOf(project)) {
      if (link['machine_id']?.toString() != machineId) continue;
      final path = link['local_path']?.toString() ?? '';
      if (path.isEmpty) continue;
      rows.add(ProjectPickerEntry(
        project: Map<String, dynamic>.from(project),
        path: path,
      ));
      break;
    }
  }
  rows.sort((a, b) => _comparePickerProjects(a.project, b.project));
  return rows;
}

/// The picker's order: the user's drag order first (`position`, from the
/// sidebar), then newest activity, then name — the same order the backend
/// lists projects in.
int _comparePickerProjects(Map a, Map b) {
  final pa = a['position'];
  final pb = b['position'];
  if (pa is int && pb is int) return pa.compareTo(pb);
  if (pa is int) return -1;
  if (pb is int) return 1;
  final at = a['last_activity_at']?.toString() ?? '';
  final bt = b['last_activity_at']?.toString() ?? '';
  if (at != bt) return at.compareTo(bt) > 0 ? -1 : 1;
  final an = a['name']?.toString() ?? '';
  final bn = b['name']?.toString() ?? '';
  return an.toLowerCase().compareTo(bn.toLowerCase());
}

/// Whether the user may link a folder on their own machine to [project]:
/// always for their own, `editor` or above on one shared with them — what
/// `PUT /projects/{id}/directories` asks for. An absent role counts as a
/// viewer, as on the web.
bool canLinkMyFolder(Map project) {
  if (project['owner'] == null) return true;
  return const {'editor', 'admin', 'owner'}.contains(project['role']?.toString() ?? 'viewer');
}

/// The picker's "Project folder not set up on <machine>" list: projects that would take the
/// user's sessions and that they may link, but that have no folder on
/// [machineId] yet — typically every project, on a machine that just
/// connected. In the picker's order, so a project keeps its place when it
/// moves up into the linked list.
List<Map<String, dynamic>> projectsNotOnMachine(
  List<dynamic> projects,
  String? machineId,
) {
  if (machineId == null || machineId.isEmpty) return const [];
  final rows = <Map<String, dynamic>>[
    for (final project in projects)
      if (project is Map &&
          project['is_archived'] != true &&
          takesMySessions(project) &&
          canLinkMyFolder(project) &&
          projectFolderOn(project, machineId) == null)
        Map<String, dynamic>.from(project),
  ];
  rows.sort(_comparePickerProjects);
  return rows;
}

/// Which kind of [ProjectMachineChoice] it is.
enum ProjectMachineChoiceKind {
  /// Set up on this online machine: start in its folder there.
  linked,

  /// Set up on no online machine: ask where it lives on this one.
  setUp,

  /// Set up only on offline machines: point at one, so the composer says why
  /// nothing can start.
  offline,
}

/// Where a session in a project starts when only the project is named.
class ProjectMachineChoice {
  const ProjectMachineChoice.linked(this.machineId, String this.path) : kind = ProjectMachineChoiceKind.linked;
  const ProjectMachineChoice.setUp(this.machineId)
      : kind = ProjectMachineChoiceKind.setUp,
        path = null;
  const ProjectMachineChoice.offline(this.machineId, String this.path) : kind = ProjectMachineChoiceKind.offline;

  final ProjectMachineChoiceKind kind;
  final String machineId;

  /// The project's folder on [machineId]; null for [ProjectMachineChoiceKind.setUp].
  final String? path;

  @override
  bool operator ==(Object other) =>
      other is ProjectMachineChoice && other.kind == kind && other.machineId == machineId && other.path == path;

  @override
  int get hashCode => Object.hash(kind, machineId, path);

  @override
  String toString() => 'ProjectMachineChoice(${kind.name}, $machineId, $path)';
}

/// One of the user's machines as [pickProjectMachine] reads it.
typedef MachineAvailability = ({String machineId, bool online});

/// The machine a session in [project] starts on when the user named only the
/// project (Home's row for a project with no session). A machine where the
/// project is set up and that is online wins, so nobody is asked where a
/// project lives while one of their machines already has it; the first such
/// machine in [preferred] (the caller's order, e.g. the selected one), else in
/// [machines] order. With none, the first online machine in that same order is
/// the one to set it up on (when the user may link a folder), and failing that
/// an offline machine that has it. Null when there is nowhere to go.
ProjectMachineChoice? pickProjectMachine(
  Map project,
  List<MachineAvailability> machines,
  List<String?> preferred,
) {
  final online = {for (final m in machines) if (m.online) m.machineId};
  final known = {for (final m in machines) m.machineId};
  final order = [
    for (final id in [...preferred, ...machines.map((m) => m.machineId)])
      if (id != null && id.isNotEmpty && known.contains(id)) id,
  ];

  for (final id in order) {
    final path = projectFolderOn(project, id);
    if (path != null && online.contains(id)) return ProjectMachineChoice.linked(id, path);
  }
  if (canLinkMyFolder(project)) {
    for (final id in order) {
      if (online.contains(id)) return ProjectMachineChoice.setUp(id);
    }
  }
  for (final id in order) {
    final path = projectFolderOn(project, id);
    if (path != null) return ProjectMachineChoice.offline(id, path);
  }
  return null;
}

/// `C:\…`, `C:/…` or a `\\server` share: a Windows path, which never carries
/// over to another machine's filesystem as written.
bool _isWindowsPath(String path) => RegExp(r'^[A-Za-z]:[\\/]').hasMatch(path) || path.startsWith(r'\\');

/// Where [project] probably lives on [targetMachineId], judged from its folder
/// on the user's other [machines] — the "Set location" field's starting
/// value. A `~/…` folder carries over as written, and an absolute one under
/// that machine's home is rewritten to `~/…`, since people tend to keep the
/// same layout under their home on every machine. Failing that, an absolute
/// folder outside the home (`/srv/app`) as written. Null when the project has
/// no folder anywhere else, or only Windows ones.
String? suggestedProjectLocation(
  Map project,
  String targetMachineId,
  List<dynamic> machines,
) {
  String? fallback;
  for (final link in _directoriesOf(project)) {
    final linkMachineId = link['machine_id']?.toString();
    if (linkMachineId == targetMachineId) continue;
    final path = (link['local_path']?.toString() ?? '').trim();
    if (path.isEmpty || _isWindowsPath(path)) continue;
    if (path == '~' || path.startsWith('~/')) return canonicalPath(path, null);
    String? home;
    for (final m in machines) {
      if (machine_utils.machineId(m) == linkMachineId) {
        home = machine_utils.getMachineHomeDir(m);
        break;
      }
    }
    if (home != null && home.isNotEmpty && !_isWindowsPath(home)) {
      final below = relativeSubpath(path, home, null);
      if (below != null && below.isNotEmpty) return '~/$below';
      // The home itself says nothing about where the project is here.
      if (below == '') continue;
    }
    if (fallback == null && path.startsWith('/')) fallback = canonicalPath(path, null);
  }
  return fallback;
}

/// Chip label for the picker: the project's name, with the subfolder when the
/// directory sits below the root (`vicoa · apps/web`); the folder's own name
/// when no project claims it yet.
String directoryChipLabel(String directory, ProjectDirectoryMatch? match) {
  if (directory.trim().isEmpty) return '';
  if (match == null) return pathBasename(directory.trim());
  return match.subpath.isEmpty
      ? match.projectName
      : '${match.projectName} · ${match.subpath}';
}
