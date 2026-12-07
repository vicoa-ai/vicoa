// Spec for Home's "Shared with me" group, the Dart mirror of the web
// sidebar's `shared-with-me.test.ts`:
//   - shared projects in the server's order, their sessions under them;
//   - a tasks-only share keeps its header; your own and archived projects are
//     not listed; a project of your team is yours, not shared;
//   - sessions shared on their own gather under their owner;
//   - a followed shared project and a collaborator's session in your own
//     project leave the group;
//   - the filters keep a project's header but drop an owner group they empty.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/pages/home/shared_with_me.dart';

const ada = <String, dynamic>{
  'type': 'user',
  'id': 'ada',
  'name': 'Ada',
  'avatar_image_uri': null,
  'emoji': null,
  'updated_at': null,
};

Map<String, dynamic> project(String id, [Map<String, dynamic> overrides = const {}]) => {
      'id': id,
      'name': id,
      'is_archived': false,
      'directories': <dynamic>[],
      'owner': ada,
      'role': 'viewer',
      'scopes': ['tasks', 'sessions'],
      ...overrides,
    };

Map<String, dynamic> session(String id, String? projectId,
        {Map<String, dynamic> owner = ada, String status = 'ACTIVE'}) =>
    {
      'id': id,
      'agent_type_name': 'claude code',
      'name': id,
      'status': status,
      'project_id': projectId,
      'owner': owner,
      'viewer_role': 'viewer',
    };

List<List<Object>> keysAndIds(List<SharedGroup> groups) => [
      for (final g in groups) [g.key, g.instances.map((i) => i['id']).toList()],
    ];

void main() {
  group('groupSharedWithMe', () {
    test('lists shared projects in server order, sessions under them', () {
      final groups = groupSharedWithMe(
        [session('s1', 'beta'), session('s2', 'alpha')],
        [project('alpha'), project('beta')],
      );
      expect(keysAndIds(groups), [
        [
          'alpha',
          ['s2']
        ],
        [
          'beta',
          ['s1']
        ],
      ]);
    });

    test('keeps a tasks-only share with no sessions, and skips my own and archived projects', () {
      final groups = groupSharedWithMe(
        [],
        [
          project('board', {
            'scopes': ['tasks']
          }),
          project('mine', {'owner': null, 'role': 'owner'}),
          project('old', {'is_archived': true}),
        ],
      );
      expect(groups.map((g) => g.key), ['board']);
      expect(groups.single.hasBoard, isTrue);
      expect(groups.single.isProject, isTrue);
    });

    test("lists a team's project you are on as your own, not as shared", () {
      final groups = groupSharedWithMe(
        [session('s1', 'crew')],
        [
          project('crew', {
            'owner': {'type': 'team', 'id': 't1', 'name': 'Crew'},
            'followed': true,
            'is_team_member': true,
          }),
        ],
      );
      expect(groups, isEmpty);
    });

    test('gathers sessions shared on their own under their owner', () {
      final bo = {...ada, 'id': 'bo', 'name': 'Bo'};
      final groups = groupSharedWithMe(
        [session('s1', 'hidden'), session('s2', null, owner: bo), session('s3', null)],
        [],
      );
      expect([
        for (final g in groups) [g.key, g.label, g.instances.map((i) => i['id']).toList()]
      ], [
        [
          'owner:ada',
          'Ada',
          ['s1', 's3']
        ],
        [
          'owner:bo',
          'Bo',
          ['s2']
        ],
      ]);
      expect(groups.every((g) => !g.isProject && !g.hasBoard), isTrue);
    });

    test('leaves out a project added to the sidebar, sessions and all', () {
      final groups = groupSharedWithMe(
        [session('s1', 'added'), session('s2', 'alpha')],
        [
          project('added', {'followed': true}),
          project('alpha')
        ],
      );
      expect(keysAndIds(groups), [
        [
          'alpha',
          ['s2']
        ],
      ]);
    });

    test("leaves out a collaborator's session in a project of my own", () {
      final groups = groupSharedWithMe(
        [session('s1', 'mine'), session('s2', 'alpha')],
        [
          project('mine', {'owner': null}),
          project('alpha')
        ],
      );
      expect(keysAndIds(groups), [
        [
          'alpha',
          ['s2']
        ],
      ]);
    });

    test('lists a session once, under its project, when it is also shared on its own', () {
      // The server lists each session once whatever the paths that grant it;
      // a project grant and a direct share land it under the project.
      final groups = groupSharedWithMe(
        [session('s1', 'alpha'), session('s2', null)],
        [project('alpha')],
      );
      expect(keysAndIds(groups), [
        [
          'alpha',
          ['s1']
        ],
        [
          'owner:ada',
          ['s2']
        ],
      ]);
    });

    test('names an owner group with no name by nothing, for the header to fill', () {
      final groups = groupSharedWithMe(
        [
          session('s1', null, owner: {'type': 'user', 'id': 'x', 'name': '  '})
        ],
        [],
      );
      expect(groups.single.label, '');
    });
  });

  group('sidebar membership of shared projects', () {
    test('is added only when the server says so', () {
      expect(isFollowedSharedProject(project('p', {'followed': true})), isTrue);
      expect(isFollowedSharedProject(project('p')), isFalse);
      // Your own project is not "added": it is simply yours.
      expect(isFollowedSharedProject(project('p', {'owner': null, 'followed': true})), isFalse);
      // A project of a team you are on is your team's work, not a share.
      expect(isFollowedSharedProject(project('p', {'followed': true, 'is_team_member': true})), isFalse);
    });
  });

  group('filterSharedGroups', () {
    Map<String, dynamic> done(String id, String? projectId) => session(id, projectId, status: 'COMPLETED');
    bool open(dynamic i) => i['status'] != 'COMPLETED';

    test('keeps only the sessions that pass', () {
      final groups = filterSharedGroups(
        groupSharedWithMe([session('a', 'p1'), done('b', 'p1')], [project('p1')]),
        open,
      );
      expect(keysAndIds(groups), [
        [
          'p1',
          ['a']
        ],
      ]);
    });

    test('keeps a project with nothing left, as an own project with no session stays listed', () {
      final groups = filterSharedGroups(groupSharedWithMe([done('b', 'p1')], [project('p1')]), open);
      expect([
        for (final g in groups) [g.key, g.instances.length]
      ], [
        ['p1', 0],
      ]);
    });

    test('drops a group of sessions shared on their own once none pass', () {
      final groups = filterSharedGroups(groupSharedWithMe([done('b', null)], []), open);
      expect(groups, isEmpty);
    });
  });
}
