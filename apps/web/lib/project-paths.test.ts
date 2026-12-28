import { describe, expect, it } from 'vitest';
import type { ProjectResponse } from '@/lib/backend-api';
import {
  canonicalPath,
  directoryChipLabel,
  joinSubpath,
  newProjectFolder,
  pathBasename,
  pickerAsksFor,
  pickProjectMachine,
  projectsNotOnMachine,
  projectsOnMachine,
  relativeSubpath,
  resolveProjectForDirectory,
  suggestedProjectLocation,
  tildePath,
} from '@/lib/project-paths';

const HOME = '/Users/nick';

function project(
  name: string,
  directories: { machine_id: string; local_path: string }[],
  extra: Partial<ProjectResponse> = {},
): ProjectResponse {
  return {
    id: `id-${name}`,
    name,
    key: null,
    git_remote_url: null,
    color: null,
    icon: null,
    icon_image_uri: null,
    icon_source: null,
    is_inbox: false,
    is_archived: false,
    archived_at: null,
    directories: directories.map((d) => ({ ...d, machine_name: null })),
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

describe('canonicalPath', () => {
  it('expands ~ and drops trailing slashes', () => {
    expect(canonicalPath('~/src/app/', HOME)).toBe('/Users/nick/src/app');
    expect(canonicalPath('/', HOME)).toBe('/');
  });

  it('leaves ~ alone when the home dir is unknown', () => {
    expect(canonicalPath('~/src/app', null)).toBe('~/src/app');
  });
});

describe('tildePath', () => {
  it('writes a folder under the home with ~', () => {
    expect(tildePath('/Users/nick/src/app/', HOME)).toBe('~/src/app');
    expect(tildePath('/Users/nick', HOME)).toBe('~');
    expect(tildePath('~/src/app', HOME)).toBe('~/src/app');
  });

  it('leaves a folder outside the home, or with no home known, as is', () => {
    expect(tildePath('/srv/app', HOME)).toBe('/srv/app');
    expect(tildePath('/Users/nickel/app', HOME)).toBe('/Users/nickel/app');
    expect(tildePath('/Users/nick/app/', null)).toBe('/Users/nick/app');
  });
});

describe('relativeSubpath', () => {
  it('is empty for the root itself, in either form', () => {
    expect(relativeSubpath('~/src/app', '/Users/nick/src/app', HOME)).toBe('');
    expect(relativeSubpath('/Users/nick/src/app/', '~/src/app', HOME)).toBe('');
  });

  it('is the part below the root', () => {
    expect(relativeSubpath('~/src/app/apps/web', '~/src/app', HOME)).toBe('apps/web');
  });

  it('is null outside the root, on a path boundary', () => {
    expect(relativeSubpath('~/src/apple', '~/src/app', HOME)).toBeNull();
    expect(relativeSubpath('~/other', '~/src/app', HOME)).toBeNull();
    // A worktree lives OUTSIDE the repo — never "inside" its root.
    expect(
      relativeSubpath('~/vicoa/workspaces/app-worktrees/feat/app', '~/src/app', HOME),
    ).toBeNull();
  });
});

describe('joinSubpath', () => {
  it('joins without doubled slashes and keeps a bare base', () => {
    expect(joinSubpath('/wt/app/', 'apps/web')).toBe('/wt/app/apps/web');
    expect(joinSubpath('/wt/app', '')).toBe('/wt/app');
    expect(joinSubpath('/', 'x')).toBe('/x');
  });
});

describe('resolveProjectForDirectory', () => {
  const projects = [
    project('vicoa', [
      { machine_id: 'm1', local_path: '~/projects/vicoa-ai/vicoa' },
      { machine_id: 'm2', local_path: '/srv/vicoa' },
    ]),
    project('umbrella', [{ machine_id: 'm1', local_path: '~/projects/vicoa-ai' }]),
  ];

  it('picks the longest linked folder on the machine and splits the subpath', () => {
    const match = resolveProjectForDirectory(
      '~/projects/vicoa-ai/vicoa/apps/web',
      'm1',
      projects,
      HOME,
    );
    expect(match?.project.name).toBe('vicoa');
    expect(match?.root).toBe('~/projects/vicoa-ai/vicoa');
    expect(match?.subpath).toBe('apps/web');
  });

  it('falls back to the enclosing project for a sibling folder', () => {
    const match = resolveProjectForDirectory('~/projects/vicoa-ai/plans', 'm1', projects, HOME);
    expect(match?.project.name).toBe('umbrella');
    expect(match?.subpath).toBe('plans');
  });

  it('only considers folders on the selected machine', () => {
    expect(resolveProjectForDirectory('/srv/vicoa', 'm1', projects, HOME)).toBeNull();
    expect(resolveProjectForDirectory('/srv/vicoa', 'm2', projects, HOME)?.project.name).toBe(
      'vicoa',
    );
  });

  it('is null for a folder no project claims', () => {
    expect(resolveProjectForDirectory('~/scratch', 'm1', projects, HOME)).toBeNull();
    expect(resolveProjectForDirectory('', 'm1', projects, HOME)).toBeNull();
  });
});

describe('projectsOnMachine', () => {
  it('lists linked projects newest activity first, archived excluded', () => {
    const rows = projectsOnMachine(
      [
        project('old', [{ machine_id: 'm1', local_path: '/a' }], {
          last_activity_at: '2026-01-01T00:00:00Z',
        }),
        project('new', [{ machine_id: 'm1', local_path: '/b' }], {
          last_activity_at: '2026-02-01T00:00:00Z',
        }),
        project('never', [{ machine_id: 'm1', local_path: '/c' }]),
        project('elsewhere', [{ machine_id: 'm2', local_path: '/d' }]),
        project('gone', [{ machine_id: 'm1', local_path: '/e' }], { is_archived: true }),
      ],
      'm1',
    );
    expect(rows.map((r) => r.project.name)).toEqual(['new', 'old', 'never']);
    expect(rows[0].path).toBe('/b');
  });

  it('puts the projects the user ranked first, in rank order, ahead of recency', () => {
    const rows = projectsOnMachine(
      [
        project('newest', [{ machine_id: 'm1', local_path: '/a' }], {
          last_activity_at: '2026-03-01T00:00:00Z',
        }),
        project('second', [{ machine_id: 'm1', local_path: '/b' }], {
          position: 1,
          last_activity_at: '2026-01-01T00:00:00Z',
        }),
        project('first', [{ machine_id: 'm1', local_path: '/c' }], { position: 0 }),
        project('older', [{ machine_id: 'm1', local_path: '/d' }], {
          last_activity_at: '2026-02-01T00:00:00Z',
        }),
      ],
      'm1',
    );
    expect(rows.map((r) => r.project.name)).toEqual(['first', 'second', 'newest', 'older']);
  });
});

describe('projects that take my sessions', () => {
  const someone: ProjectResponse['owner'] = {
    type: 'user',
    id: 'u2',
    name: 'Someone',
    avatar_image_uri: null,
    emoji: null,
    updated_at: null,
  };
  const link = [{ machine_id: 'm1', local_path: '~/src/alpha' }];
  const unfollowed = project('unfollowed', link, { owner: someone, followed: false });
  const followed = project('followed', link, { owner: someone, followed: true });
  const team = project('team', link, { owner: someone, is_team_member: true });

  it('skips a shared project the user does not follow', () => {
    // The backend would file the session into the user's own project instead.
    expect(resolveProjectForDirectory('~/src/alpha', 'm1', [unfollowed], HOME)).toBeNull();
    expect(projectsOnMachine([unfollowed], 'm1')).toEqual([]);
  });

  it('offers followed shared projects and team projects', () => {
    expect(resolveProjectForDirectory('~/src/alpha', 'm1', [followed], HOME)?.project.name).toBe(
      'followed',
    );
    expect(projectsOnMachine([team, unfollowed], 'm1').map((r) => r.project.name)).toEqual([
      'team',
    ]);
  });
});

describe('projectsNotOnMachine', () => {
  const someone: ProjectResponse['owner'] = {
    type: 'user',
    id: 'u2',
    name: 'Someone',
    avatar_image_uri: null,
    emoji: null,
    updated_at: null,
  };

  it('lists the projects with no folder on this machine, in the picker order', () => {
    const rows = projectsNotOnMachine(
      [
        project('here', [{ machine_id: 'm1', local_path: '/a' }]),
        project('older', [{ machine_id: 'm2', local_path: '/b' }], {
          last_activity_at: '2026-01-01T00:00:00Z',
        }),
        project('newer', [{ machine_id: 'm2', local_path: '/c' }], {
          last_activity_at: '2026-02-01T00:00:00Z',
        }),
        project('nowhere', []),
        project('ranked', [], { position: 0 }),
        project('gone', [], { is_archived: true }),
      ],
      'm1',
    );
    expect(rows.map((p) => p.name)).toEqual(['ranked', 'newer', 'older', 'nowhere']);
  });

  it('leaves out shared projects the user can not link a folder to', () => {
    const rows = projectsNotOnMachine(
      [
        project('viewer', [], { owner: someone, followed: true, role: 'viewer' }),
        project('editor', [], { owner: someone, followed: true, role: 'editor' }),
        project('unfollowed', [], { owner: someone, followed: false, role: 'editor' }),
        project('team', [], { owner: someone, is_team_member: true, role: 'editor' }),
      ],
      'm1',
    );
    expect(rows.map((p) => p.name)).toEqual(['editor', 'team']);
  });
});

describe('pickerAsksFor', () => {
  const linked = project('vicoa', [{ machine_id: 'm1', local_path: '~/src/vicoa' }]);

  it('asks for a project when the picker lists one, set up there or not', () => {
    expect(pickerAsksFor([linked], 'm1')).toBe('project');
    expect(pickerAsksFor([linked], 'm2')).toBe('project');
  });

  it('asks for a folder when there is no project to list', () => {
    expect(pickerAsksFor([], 'm1')).toBe('folder');
    expect(pickerAsksFor([{ ...linked, is_archived: true }], 'm1')).toBe('folder');
  });

  it('asks for a project while projects are loading', () => {
    expect(pickerAsksFor(undefined, 'm1')).toBe('project');
  });
});

describe('pickProjectMachine', () => {
  const machines = [
    { machine_id: 'desk', online: true },
    { machine_id: 'laptop', online: true },
    { machine_id: 'cloud', online: false },
  ];
  const onLaptopAndCloud = project('app', [
    { machine_id: 'laptop', local_path: '~/code/app' },
    { machine_id: 'cloud', local_path: '/srv/app' },
  ]);

  it('starts on an online machine that has the project, without asking', () => {
    // Sitting at the desktop, which has never seen it: the laptop has it, use it.
    expect(pickProjectMachine(onLaptopAndCloud, machines, ['desk'])).toEqual({
      kind: 'linked',
      machineId: 'laptop',
      path: '~/code/app',
    });
  });

  it('takes the first preferred machine that has it, then the machine order', () => {
    const everywhere = project('app', [
      { machine_id: 'desk', local_path: '~/a' },
      { machine_id: 'laptop', local_path: '~/b' },
    ]);
    expect(pickProjectMachine(everywhere, machines, ['desk', 'laptop'])).toMatchObject({
      machineId: 'desk',
    });
    expect(pickProjectMachine(everywhere, machines, [null, 'laptop', 'desk'])).toMatchObject({
      machineId: 'laptop',
    });
    expect(pickProjectMachine(everywhere, machines, [])).toMatchObject({ machineId: 'desk' });
    // A preference the list doesn't know (a removed machine) is skipped.
    expect(pickProjectMachine(everywhere, machines, ['gone', 'laptop'])).toMatchObject({
      machineId: 'laptop',
    });
  });

  it('asks where it lives only when no online machine has it', () => {
    const onCloud = project('app', [{ machine_id: 'cloud', local_path: '/srv/app' }]);
    expect(pickProjectMachine(onCloud, machines, ['laptop', 'desk'])).toEqual({
      kind: 'set-up',
      machineId: 'laptop',
    });
    expect(pickProjectMachine(project('new', []), machines, [null, 'desk'])).toEqual({
      kind: 'set-up',
      machineId: 'desk',
    });
  });

  it('falls back to an offline machine that has it', () => {
    const offlineOnly = [
      { machine_id: 'desk', online: false },
      { machine_id: 'cloud', online: false },
    ];
    const onCloud = project('app', [{ machine_id: 'cloud', local_path: '/srv/app' }]);
    expect(pickProjectMachine(onCloud, offlineOnly, ['desk'])).toEqual({
      kind: 'offline',
      machineId: 'cloud',
      path: '/srv/app',
    });
    expect(pickProjectMachine(project('new', []), offlineOnly, ['desk'])).toBeNull();
  });

  it('never offers to set up a shared project the user can not link', () => {
    const viewerOnly = project('shared', [{ machine_id: 'cloud', local_path: '/srv/app' }], {
      owner: { type: 'user', id: 'u2', name: 'S', avatar_image_uri: null, emoji: null, updated_at: null },
      role: 'viewer',
    });
    expect(pickProjectMachine(viewerOnly, machines, ['desk'])).toMatchObject({
      kind: 'offline',
      machineId: 'cloud',
    });
  });
});

describe('suggestedProjectLocation', () => {
  const machines = [
    { machine_id: 'm1', home_dir: '/Users/nick' },
    { machine_id: 'm2', home_dir: '/home/nick' },
    { machine_id: 'm3', home_dir: 'C:\\Users\\nick' },
  ];

  it('carries a ~/ folder over as written', () => {
    const p = project('app', [{ machine_id: 'm2', local_path: '~/code/app/' }]);
    expect(suggestedProjectLocation(p, 'm1', machines)).toBe('~/code/app');
  });

  it("rewrites a folder under the other machine's home to ~/", () => {
    const p = project('app', [{ machine_id: 'm2', local_path: '/home/nick/code/app' }]);
    expect(suggestedProjectLocation(p, 'm1', machines)).toBe('~/code/app');
  });

  it('prefers a folder that carries over to one outside the home', () => {
    const p = project('app', [
      { machine_id: 'm2', local_path: '/srv/app' },
      { machine_id: 'm4', local_path: '~/src/app' },
    ]);
    expect(suggestedProjectLocation(p, 'm1', machines)).toBe('~/src/app');
    const only = project('app', [{ machine_id: 'm2', local_path: '/srv/app' }]);
    expect(suggestedProjectLocation(only, 'm1', machines)).toBe('/srv/app');
  });

  it('ignores the target machine, Windows folders and the home itself', () => {
    expect(
      suggestedProjectLocation(
        project('app', [
          { machine_id: 'm1', local_path: '~/here' },
          { machine_id: 'm3', local_path: 'C:\\Users\\nick\\app' },
          { machine_id: 'm2', local_path: '/home/nick' },
        ]),
        'm1',
        machines,
      ),
    ).toBeNull();
    expect(suggestedProjectLocation(project('app', []), 'm1', machines)).toBeNull();
  });
});

describe('directoryChipLabel', () => {
  const vicoa = project('vicoa', [{ machine_id: 'm1', local_path: '~/src/vicoa' }]);

  it('is the project name, with the subfolder when below the root', () => {
    expect(
      directoryChipLabel('~/src/vicoa', { project: vicoa, root: '~/src/vicoa', subpath: '' }),
    ).toBe('vicoa');
    expect(
      directoryChipLabel('~/src/vicoa/apps/web', {
        project: vicoa,
        root: '~/src/vicoa',
        subpath: 'apps/web',
      }),
    ).toBe('vicoa · apps/web');
  });

  it("is the folder's own name when no project claims it", () => {
    expect(directoryChipLabel('~/scratch/thing/', null)).toBe('thing');
    expect(pathBasename('/')).toBe('/');
  });
});

describe('newProjectFolder', () => {
  const M = 'machine-a';
  const projects = [project('projects', [{ machine_id: M, local_path: '~/projects' }])];
  const session = (fields: {
    project?: string;
    repo_root?: string;
    git_remote_url?: string;
    machine_id?: string | null;
  }) => ({
    machine_id: fields.machine_id === undefined ? M : fields.machine_id,
    project: fields.project,
    home_dir: HOME,
    instance_metadata: { repo_root: fields.repo_root, git_remote_url: fields.git_remote_url },
  });

  it('offers a plain subfolder that sits under a parent folder project', () => {
    expect(newProjectFolder(session({ project: '~/projects/scratch' }), projects)).toBe(
      '~/projects/scratch',
    );
  });

  it('offers the repo root for a git session, not its subfolder', () => {
    expect(
      newProjectFolder(session({ project: '~/projects/hq/src', repo_root: '~/projects/hq' }), projects),
    ).toBe('~/projects/hq');
  });

  it('hides once a project is linked at the folder, in either path form', () => {
    expect(newProjectFolder(session({ project: '~/projects' }), projects)).toBeNull();
    expect(newProjectFolder(session({ project: '/Users/nick/projects' }), projects)).toBeNull();
  });

  it('hides when a project is linked inside the folder (a split monorepo)', () => {
    const web = [project('web', [{ machine_id: M, local_path: '~/mono/apps/web' }])];
    expect(
      newProjectFolder(session({ project: '~/mono/apps/web/src', repo_root: '~/mono' }), web),
    ).toBeNull();
  });

  it('counts only links on the session machine', () => {
    const elsewhere = [project('scratch', [{ machine_id: 'machine-b', local_path: '~/projects/scratch' }])];
    expect(newProjectFolder(session({ project: '~/projects/scratch' }), elsewhere)).toBe(
      '~/projects/scratch',
    );
  });

  it('counts archived projects', () => {
    const archived = [
      project('scratch', [{ machine_id: M, local_path: '~/projects/scratch' }], { is_archived: true }),
    ];
    expect(newProjectFolder(session({ project: '~/projects/scratch' }), archived)).toBeNull();
  });

  it('hides when a project already carries the session remote', () => {
    const remote = 'git@github.com:someone/hq.git';
    const hq = [project('hq', [], { git_remote_url: remote })];
    expect(
      newProjectFolder(
        session({ project: '~/projects/hq', repo_root: '~/projects/hq', git_remote_url: remote }),
        hq,
      ),
    ).toBeNull();
  });

  it('hides when a project carries the session remote under another spelling', () => {
    const hq = [
      project('hq', [], {
        git_remote_url: 'https://github.com/someone/hq',
        git_remote_key: 'github.com/someone/hq',
      }),
    ];
    expect(
      newProjectFolder(
        session({
          project: '~/projects/hq',
          repo_root: '~/projects/hq',
          git_remote_url: 'git@github.com:someone/hq.git',
        }),
        hq,
      ),
    ).toBeNull();
  });

  it('never offers the home folder or root, or a session with no machine', () => {
    expect(newProjectFolder(session({ project: '~' }), [])).toBeNull();
    expect(newProjectFolder(session({ project: HOME }), [])).toBeNull();
    expect(newProjectFolder(session({ project: '/' }), [])).toBeNull();
    expect(newProjectFolder(session({ project: '~/scratch', machine_id: null }), [])).toBeNull();
  });
});
