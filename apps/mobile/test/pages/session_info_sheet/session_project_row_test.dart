import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/session_info_sheet/session_project_row.dart';

Map<String, dynamic> _project(String id, String name, Map<String, dynamic> extra) => {
      'id': id,
      'name': name,
      'is_archived': false,
      'role': 'owner',
      'scopes': ['sessions', 'tasks'],
      'followed': true,
      'owner': null,
      ...extra,
    };

const _team = {'type': 'team', 'id': 't1', 'name': 'Acme'};
const _someone = {'type': 'user', 'id': 'u2', 'name': 'Dana'};

final _projects = [
  _project('own', 'Lighthouse', {}),
  _project('archived', 'Old site', {'is_archived': true, 'archived_at': '2026-11-01T00:00:00Z'}),
  _project('team', 'Team app', {'owner': _team, 'is_team_member': true, 'role': 'editor', 'scopes': ['sessions']}),
  _project('viewer', 'Read only', {'owner': _someone, 'role': 'viewer'}),
  _project('tasks-only', 'Tasks only', {'owner': _someone, 'role': 'editor', 'scopes': ['tasks']}),
  _project('not-followed', 'Not followed', {'owner': _someone, 'role': 'admin', 'followed': false}),
  _project('shared', 'Shared docs', {'owner': _someone, 'role': 'admin'}),
  _project('commenter', 'Commenter', {'owner': _someone, 'role': 'commenter'}),
  {'id': 'old-own', 'name': 'Old own', 'role': 'owner', 'scopes': ['sessions'], 'owner': null},
  {'id': 'old-shared', 'name': 'Old shared', 'role': 'admin', 'scopes': ['sessions'], 'owner': _someone},
  {'id': 'bare', 'name': 'Bare', 'owner': null},
];

void main() {
  setUpAll(() {
    GoogleFonts.config.allowRuntimeFetching = false;
  });

  group('fileableProjects', () {
    test('keeps what the web keeps, in the order given', () {
      expect(
        fileableProjects(_projects).map((p) => p['id']).toList(),
        ['own', 'team', 'shared', 'old-own'],
      );
    });

    test('no `followed` (older backend): one\'s own project counts, a shared one doesn\'t', () {
      final ids = fileableProjects(_projects).map((p) => p['id']);
      expect(ids, contains('old-own'));
      expect(ids, isNot(contains('old-shared')));
    });

    test('no role or scopes reads as a viewer with no areas', () {
      expect(fileableProjects(_projects).map((p) => p['id']), isNot(contains('bare')));
    });

    test('ignores entries that are not projects', () {
      expect(fileableProjects([null, 'x', 3]), isEmpty);
    });
  });

  group('canMoveSessionToProject', () {
    test('your own session, with somewhere to file it', () {
      expect(canMoveSessionToProject('s1', {'id': 's1', 'is_owner': true}, _projects), isTrue);
    });

    test('a list row with no `is_owner` and no `owner` is yours', () {
      expect(canMoveSessionToProject('s1', {'id': 's1'}, _projects), isTrue);
    });

    test('not on someone else\'s session', () {
      expect(canMoveSessionToProject('s1', {'id': 's1', 'is_owner': false}, _projects), isFalse);
      expect(canMoveSessionToProject('s1', {'id': 's1', 'owner': _someone}, _projects), isFalse);
    });

    test('not when no project can take it', () {
      expect(canMoveSessionToProject('s1', {'id': 's1'}, [_projects[1], _projects[3]]), isFalse);
      expect(canMoveSessionToProject('s1', {'id': 's1'}, const []), isFalse);
    });

    test('not on the welcome sample session', () {
      expect(canMoveSessionToProject('welcome-to-vicoa', {'id': 'welcome-to-vicoa'}, _projects), isFalse);
    });
  });

  group('patchCachedInstance', () {
    setUp(() async {
      SharedPreferences.setMockInitialValues({});
      FFAppState().prefs = await SharedPreferences.getInstance();
    });

    test('writes the new project into the stored copy, which survives a restart', () async {
      FFAppState().cachedAgentInstances = [
        {'id': 's1', 'name': 'Fix CI', 'project_id': 'own'},
        {'id': 's2', 'name': 'Docs', 'project_id': null},
      ];
      patchCachedInstance('s1', {'project_id': 'team'});
      expect(FFAppState().cachedAgentInstances.first['project_id'], 'team');
      expect(FFAppState().cachedAgentInstances.first['name'], 'Fix CI');
      expect(FFAppState().cachedAgentInstances.last['project_id'], isNull);
      final stored = jsonDecode(FFAppState().prefs.getString('ff_cachedAgentInstances')!) as List;
      expect(stored.first['project_id'], 'team');
    });

    test('leaves the list alone for a session it does not hold', () {
      FFAppState().cachedAgentInstances = [
        {'id': 's1', 'project_id': 'own'},
      ];
      patchCachedInstance('s9', {'project_id': 'team'});
      expect(FFAppState().cachedAgentInstances, [
        {'id': 's1', 'project_id': 'own'},
      ]);
    });
  });

  group('SessionProjectRow', () {
    Future<({List<String?> moves, List<String> messages, List<String?> moved})> pump(
      WidgetTester tester, {
      String? current = 'own',
      bool saves = true,
    }) async {
      final moves = <String?>[];
      final messages = <String>[];
      final moved = <String?>[];
      await tester.pumpWidget(MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(
          body: Align(
            alignment: Alignment.topCenter,
            child: SessionProjectRow(
              projects: _projects,
              currentProjectId: current,
              move: (projectId) async {
                moves.add(projectId);
                return saves;
              },
              showMessage: (message) async => messages.add(message),
              onMoved: moved.add,
            ),
          ),
        ),
      ));
      return (moves: moves, messages: messages, moved: moved);
    }

    Finder option(String label) =>
        find.ancestor(of: find.text(label).last, matching: find.byType(InkWell)).first;

    testWidgets('names the session\'s project, or No project', (tester) async {
      await pump(tester);
      expect(find.text('Project'), findsOneWidget);
      expect(find.text('Lighthouse'), findsOneWidget);

      await pump(tester, current: null);
      expect(find.text('No project'), findsOneWidget);
    });

    testWidgets('opens the fileable projects, then No project, the current one checked', (tester) async {
      await pump(tester);
      await tester.tap(find.text('Lighthouse'));
      await tester.pumpAndSettle();

      for (final name in ['Team app', 'Shared docs', 'Old own', 'No project']) {
        expect(find.text(name), findsOneWidget, reason: name);
      }
      for (final name in ['Old site', 'Read only', 'Tasks only', 'Not followed', 'Commenter', 'Old shared', 'Bare']) {
        expect(find.text(name), findsNothing, reason: name);
      }
      // The row and the picker both name the current project.
      expect(find.text('Lighthouse'), findsNWidgets(2));
      expect(find.byIcon(Icons.check_rounded), findsOneWidget);
      expect(find.descendant(of: option('Lighthouse'), matching: find.byIcon(Icons.check_rounded)), findsOneWidget);

      final noProjectTop = tester.getTopLeft(find.text('No project')).dy;
      for (final name in ['Lighthouse', 'Team app', 'Shared docs', 'Old own']) {
        expect(tester.getTopLeft(find.text(name).last).dy, lessThan(noProjectTop), reason: name);
      }
    });

    testWidgets('choosing another project moves the session there', (tester) async {
      final calls = await pump(tester);
      await tester.tap(find.text('Lighthouse'));
      await tester.pumpAndSettle();
      await tester.tap(option('Team app'));
      await tester.pumpAndSettle();

      expect(calls.moves, ['team']);
      expect(calls.moved, ['team']);
      expect(calls.messages, isEmpty);
      expect(find.text('Team app'), findsOneWidget);
      expect(find.text('Lighthouse'), findsNothing);
    });

    testWidgets('No project moves it out with null', (tester) async {
      final calls = await pump(tester);
      await tester.tap(find.text('Lighthouse'));
      await tester.pumpAndSettle();
      await tester.tap(option('No project'));
      await tester.pumpAndSettle();

      expect(calls.moves, [null]);
      expect(calls.moved, [null]);
      expect(find.text('No project'), findsOneWidget);
    });

    testWidgets('picking the current project again sends nothing', (tester) async {
      final calls = await pump(tester);
      await tester.tap(find.text('Lighthouse'));
      await tester.pumpAndSettle();
      await tester.tap(option('Lighthouse'));
      await tester.pumpAndSettle();

      expect(calls.moves, isEmpty);
      expect(calls.moved, isEmpty);
    });

    testWidgets('a failed move says so and keeps the old project', (tester) async {
      final calls = await pump(tester, saves: false);
      await tester.tap(find.text('Lighthouse'));
      await tester.pumpAndSettle();
      await tester.tap(option('Team app'));
      await tester.pumpAndSettle();

      expect(calls.moves, ['team']);
      expect(calls.moved, isEmpty);
      expect(calls.messages, ['Failed to move session']);
      expect(find.text('Lighthouse'), findsOneWidget);
      expect(find.text('Team app'), findsNothing);
    });
  });
}
