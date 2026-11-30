// Spec for the project-first picker's path helpers — the Dart mirror of the
// web's `lib/project-paths.test.ts`.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/project_paths.dart';

const home = '/Users/nick';

Map<String, dynamic> project(
  String name,
  List<Map<String, String>> directories, {
  String? lastActivityAt,
  int? position,
  bool archived = false,
}) =>
    {
      'id': 'id-$name',
      'name': name,
      'is_archived': archived,
      'last_activity_at': lastActivityAt,
      'position': position,
      'directories': directories,
    };

/// Someone else, as the owner of a project shared with the user.
const someone = {'type': 'user', 'id': 'u2', 'name': 'Someone'};

void main() {
  group('canonicalPath', () {
    test('expands ~ and drops trailing slashes', () {
      expect(canonicalPath('~/src/app/', home), '/Users/nick/src/app');
      expect(canonicalPath('/', home), '/');
    });

    test('leaves ~ alone when the home dir is unknown', () {
      expect(canonicalPath('~/src/app', null), '~/src/app');
    });
  });

  group('tildePath', () {
    test('writes a folder under the home with ~', () {
      expect(tildePath('/Users/nick/src/app/', home), '~/src/app');
      expect(tildePath('/Users/nick', home), '~');
      expect(tildePath('~/src/app', home), '~/src/app');
    });

    test('leaves a folder outside the home, or with no home known, as is', () {
      expect(tildePath('/srv/app', home), '/srv/app');
      expect(tildePath('/Users/nickel/app', home), '/Users/nickel/app');
      expect(tildePath('/Users/nick/app/', null), '/Users/nick/app');
    });
  });

  group('homeRelative', () {
    test('is the part of a ~/ path below the home', () {
      expect(homeRelative('~/src/app/'), 'src/app');
      expect(homeRelative('~'), '');
    });

    test('is null outside the home', () {
      expect(homeRelative('/srv/app'), isNull);
      expect(homeRelative('~other/app'), isNull);
    });
  });

  group('relativeSubpath', () {
    test('is empty for the root itself, in either form', () {
      expect(relativeSubpath('~/src/app', '/Users/nick/src/app', home), '');
      expect(relativeSubpath('/Users/nick/src/app/', '~/src/app', home), '');
    });

    test('is the part below the root', () {
      expect(relativeSubpath('~/src/app/apps/web', '~/src/app', home), 'apps/web');
    });

    test('is null outside the root, on a path boundary', () {
      expect(relativeSubpath('~/src/apple', '~/src/app', home), isNull);
      // A worktree lives OUTSIDE the repo — never "inside" its root.
      expect(
        relativeSubpath('~/vicoa/workspaces/app-worktrees/feat/app', '~/src/app', home),
        isNull,
      );
    });
  });

  group('joinSubpath', () {
    test('joins without doubled slashes and keeps a bare base', () {
      expect(joinSubpath('/wt/app/', 'apps/web'), '/wt/app/apps/web');
      expect(joinSubpath('/wt/app', ''), '/wt/app');
      expect(joinSubpath('/', 'x'), '/x');
    });
  });

  group('resolveProjectForDirectory', () {
    final projects = [
      project('vicoa', [
        {'machine_id': 'm1', 'local_path': '~/projects/vicoa-ai/vicoa'},
        {'machine_id': 'm2', 'local_path': '/srv/vicoa'},
      ]),
      project('umbrella', [
        {'machine_id': 'm1', 'local_path': '~/projects/vicoa-ai'},
      ]),
    ];

    test('picks the longest linked folder on the machine and splits the subpath', () {
      final match = resolveProjectForDirectory(
        '~/projects/vicoa-ai/vicoa/apps/web',
        'm1',
        projects,
        home,
      );
      expect(match?.projectName, 'vicoa');
      expect(match?.root, '~/projects/vicoa-ai/vicoa');
      expect(match?.subpath, 'apps/web');
    });

    test('falls back to the enclosing project for a sibling folder', () {
      final match =
          resolveProjectForDirectory('~/projects/vicoa-ai/plans', 'm1', projects, home);
      expect(match?.projectName, 'umbrella');
      expect(match?.subpath, 'plans');
    });

    test('only considers folders on the selected machine', () {
      expect(resolveProjectForDirectory('/srv/vicoa', 'm1', projects, home), isNull);
      expect(
        resolveProjectForDirectory('/srv/vicoa', 'm2', projects, home)?.projectName,
        'vicoa',
      );
    });

    test('is null for a folder no project claims', () {
      expect(resolveProjectForDirectory('~/scratch', 'm1', projects, home), isNull);
      expect(resolveProjectForDirectory('', 'm1', projects, home), isNull);
    });
  });

  group('projectsOnMachine', () {
    test('lists linked projects newest activity first, archived excluded', () {
      final rows = projectsOnMachine(
        [
          project('old', [{'machine_id': 'm1', 'local_path': '/a'}],
              lastActivityAt: '2026-01-01T00:00:00Z'),
          project('new', [{'machine_id': 'm1', 'local_path': '/b'}],
              lastActivityAt: '2026-02-01T00:00:00Z'),
          project('never', [{'machine_id': 'm1', 'local_path': '/c'}]),
          project('elsewhere', [{'machine_id': 'm2', 'local_path': '/d'}]),
          project('gone', [{'machine_id': 'm1', 'local_path': '/e'}], archived: true),
        ],
        'm1',
      );
      expect(rows.map((r) => r.name).toList(), ['new', 'old', 'never']);
      expect(rows.first.path, '/b');
    });

    test('puts the projects the user ranked first, in rank order, ahead of recency', () {
      final rows = projectsOnMachine(
        [
          project('newest', [{'machine_id': 'm1', 'local_path': '/a'}],
              lastActivityAt: '2026-03-01T00:00:00Z'),
          project('second', [{'machine_id': 'm1', 'local_path': '/b'}],
              position: 1, lastActivityAt: '2026-01-01T00:00:00Z'),
          project('first', [{'machine_id': 'm1', 'local_path': '/c'}], position: 0),
          project('older', [{'machine_id': 'm1', 'local_path': '/d'}],
              lastActivityAt: '2026-02-01T00:00:00Z'),
        ],
        'm1',
      );
      expect(rows.map((r) => r.name).toList(), ['first', 'second', 'newest', 'older']);
    });
  });

  group('projects that take my sessions', () {
    final link = [
      {'machine_id': 'm1', 'local_path': '~/src/alpha'}
    ];
    final unfollowed = {
      ...project('unfollowed', link),
      'owner': someone,
      'followed': false,
    };
    final followed = {...project('followed', link), 'owner': someone, 'followed': true};
    final team = {...project('team', link), 'owner': someone, 'is_team_member': true};

    test('skips a shared project the user does not follow', () {
      // The backend would file the session into the user's own project instead.
      expect(resolveProjectForDirectory('~/src/alpha', 'm1', [unfollowed], home), isNull);
      expect(projectsOnMachine([unfollowed], 'm1'), isEmpty);
    });

    test('offers followed shared projects and team projects', () {
      expect(
        resolveProjectForDirectory('~/src/alpha', 'm1', [followed], home)?.projectName,
        'followed',
      );
      expect(projectsOnMachine([team, unfollowed], 'm1').map((r) => r.name).toList(), ['team']);
    });
  });

  group('directoryChipLabel', () {
    final vicoa = project('vicoa', [{'machine_id': 'm1', 'local_path': '~/src/vicoa'}]);

    test('is the project name, with the subfolder when below the root', () {
      expect(
        directoryChipLabel(
          '~/src/vicoa',
          ProjectDirectoryMatch(project: vicoa, root: '~/src/vicoa', subpath: ''),
        ),
        'vicoa',
      );
      expect(
        directoryChipLabel(
          '~/src/vicoa/apps/web',
          ProjectDirectoryMatch(project: vicoa, root: '~/src/vicoa', subpath: 'apps/web'),
        ),
        'vicoa · apps/web',
      );
    });

    test("is the folder's own name when no project claims it", () {
      expect(directoryChipLabel('~/scratch/thing/', null), 'thing');
    });
  });

  group('projectsNotOnMachine', () {
    test('lists the projects with no folder on this machine, in the picker order', () {
      final rows = projectsNotOnMachine(
        [
          project('here', [{'machine_id': 'm1', 'local_path': '/a'}]),
          project('older', [{'machine_id': 'm2', 'local_path': '/b'}],
              lastActivityAt: '2026-01-01T00:00:00Z'),
          project('newer', [{'machine_id': 'm2', 'local_path': '/c'}],
              lastActivityAt: '2026-02-01T00:00:00Z'),
          project('nowhere', []),
          project('ranked', [], position: 0),
          project('gone', [], archived: true),
        ],
        'm1',
      );
      expect(rows.map((p) => p['name']).toList(), ['ranked', 'newer', 'older', 'nowhere']);
    });

    test('leaves out shared projects the user can not link a folder to', () {
      final rows = projectsNotOnMachine(
        [
          {...project('viewer', []), 'owner': someone, 'followed': true, 'role': 'viewer'},
          {...project('editor', []), 'owner': someone, 'followed': true, 'role': 'editor'},
          {...project('unfollowed', []), 'owner': someone, 'followed': false, 'role': 'editor'},
          {...project('team', []), 'owner': someone, 'is_team_member': true, 'role': 'editor'},
          // No role reported reads as a viewer.
          {...project('unknown', []), 'owner': someone, 'followed': true},
        ],
        'm1',
      );
      expect(rows.map((p) => p['name']).toList(), ['editor', 'team']);
    });
  });

  group('pickProjectMachine', () {
    const List<MachineAvailability> machines = [
      (machineId: 'desk', online: true),
      (machineId: 'laptop', online: true),
      (machineId: 'cloud', online: false),
    ];
    final onLaptopAndCloud = project('app', [
      {'machine_id': 'laptop', 'local_path': '~/code/app'},
      {'machine_id': 'cloud', 'local_path': '/srv/app'},
    ]);

    test('starts on an online machine that has the project, without asking', () {
      // Selected the desktop, which has never seen it: the laptop has it, use it.
      expect(
        pickProjectMachine(onLaptopAndCloud, machines, ['desk']),
        const ProjectMachineChoice.linked('laptop', '~/code/app'),
      );
    });

    test('takes the first preferred machine that has it, then the machine order', () {
      final everywhere = project('app', [
        {'machine_id': 'desk', 'local_path': '~/a'},
        {'machine_id': 'laptop', 'local_path': '~/b'},
      ]);
      expect(pickProjectMachine(everywhere, machines, ['desk', 'laptop'])?.machineId, 'desk');
      expect(pickProjectMachine(everywhere, machines, [null, 'laptop', 'desk'])?.machineId, 'laptop');
      expect(pickProjectMachine(everywhere, machines, [])?.machineId, 'desk');
      // A preference the list doesn't know (a removed machine) is skipped.
      expect(pickProjectMachine(everywhere, machines, ['gone', 'laptop'])?.machineId, 'laptop');
    });

    test('asks where it lives only when no online machine has it', () {
      final onCloud = project('app', [{'machine_id': 'cloud', 'local_path': '/srv/app'}]);
      expect(
        pickProjectMachine(onCloud, machines, ['laptop', 'desk']),
        const ProjectMachineChoice.setUp('laptop'),
      );
      expect(
        pickProjectMachine(project('new', []), machines, [null, 'desk']),
        const ProjectMachineChoice.setUp('desk'),
      );
    });

    test('falls back to an offline machine that has it', () {
      const List<MachineAvailability> offlineOnly = [
        (machineId: 'desk', online: false),
        (machineId: 'cloud', online: false),
      ];
      final onCloud = project('app', [{'machine_id': 'cloud', 'local_path': '/srv/app'}]);
      expect(
        pickProjectMachine(onCloud, offlineOnly, ['desk']),
        const ProjectMachineChoice.offline('cloud', '/srv/app'),
      );
      expect(pickProjectMachine(project('new', []), offlineOnly, ['desk']), isNull);
    });

    test('never offers to set up a shared project the user can not link', () {
      final viewerOnly = {
        ...project('shared', [{'machine_id': 'cloud', 'local_path': '/srv/app'}]),
        'owner': someone,
        'role': 'viewer',
      };
      final choice = pickProjectMachine(viewerOnly, machines, ['desk']);
      expect(choice?.kind, ProjectMachineChoiceKind.offline);
      expect(choice?.machineId, 'cloud');
    });
  });

  group('suggestedProjectLocation', () {
    final machines = [
      {'machine_id': 'm1', 'home_dir': '/Users/nick'},
      {'machine_id': 'm2', 'home_dir': '/home/nick'},
      {'machine_id': 'm3', 'home_dir': r'C:\Users\nick'},
    ];

    test('carries a ~/ folder over as written', () {
      final p = project('app', [{'machine_id': 'm2', 'local_path': '~/code/app/'}]);
      expect(suggestedProjectLocation(p, 'm1', machines), '~/code/app');
    });

    test("rewrites a folder under the other machine's home to ~/", () {
      final p = project('app', [{'machine_id': 'm2', 'local_path': '/home/nick/code/app'}]);
      expect(suggestedProjectLocation(p, 'm1', machines), '~/code/app');
    });

    test('reads the home from the metadata of a machine row too', () {
      final p = project('app', [{'machine_id': 'm5', 'local_path': '/home/ci/code/app'}]);
      final withMetadata = [
        {
          'machine_id': 'm5',
          'metadata': {'home_dir': '/home/ci'},
        },
      ];
      expect(suggestedProjectLocation(p, 'm1', withMetadata), '~/code/app');
    });

    test('prefers a folder that carries over to one outside the home', () {
      final p = project('app', [
        {'machine_id': 'm2', 'local_path': '/srv/app'},
        {'machine_id': 'm4', 'local_path': '~/src/app'},
      ]);
      expect(suggestedProjectLocation(p, 'm1', machines), '~/src/app');
      final only = project('app', [{'machine_id': 'm2', 'local_path': '/srv/app'}]);
      expect(suggestedProjectLocation(only, 'm1', machines), '/srv/app');
    });

    test('ignores the target machine, Windows folders and the home itself', () {
      expect(
        suggestedProjectLocation(
          project('app', [
            {'machine_id': 'm1', 'local_path': '~/here'},
            {'machine_id': 'm3', 'local_path': r'C:\Users\nick\app'},
            {'machine_id': 'm2', 'local_path': '/home/nick'},
          ]),
          'm1',
          machines,
        ),
        isNull,
      );
      expect(suggestedProjectLocation(project('app', []), 'm1', machines), isNull);
    });
  });

  group('projectFolderOn', () {
    final p = project('app', [
      {'machine_id': 'm1', 'local_path': '~/code/app'},
      {'machine_id': 'm2', 'local_path': ''},
    ]);

    test("is the project's folder on the machine, or null when it has none", () {
      expect(projectFolderOn(p, 'm1'), '~/code/app');
      expect(projectFolderOn(p, 'm2'), isNull);
      expect(projectFolderOn(p, 'm3'), isNull);
      expect(projectFolderOn(p, null), isNull);
    });
  });
}
