// "Set up <project> on <machine>": the folder a project lives in on one machine. It
// starts from the project's folder on another machine, asks the machine
// whether the folder is there (`list-files`), browses its home over RPC, and
// saves the link — or points at a machine that already has the project.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/pages/new_session/components/set_project_location_sheet.dart';

const _mini = {'machine_id': 'mini', 'display_name': 'mini', 'home_dir': '/Users/nick'};
const _book = {'machine_id': 'book', 'display_name': 'book', 'home_dir': '/Users/nick'};
const _cloud = {'machine_id': 'cloud', 'display_name': 'cloud', 'home_dir': '/home/nick'};

Map<String, dynamic> _project(List<Map<String, String>> directories) => {
      'id': 'p1',
      'name': 'app',
      'directories': directories,
    };

/// A daemon whose home (`/Users/nick`) has the folders in [tree] (paths below
/// the home, `''` for the home itself) and nothing else.
class _FakeMachine {
  _FakeMachine(this.tree);
  final Map<String, List<String>> tree;
  final calls = <Map<String, dynamic>>[];

  /// [cwd] below the home, as the daemon expands it; null outside the home.
  static String? _belowHome(String cwd) {
    var c = cwd;
    while (c.length > 1 && c.endsWith('/')) {
      c = c.substring(0, c.length - 1);
    }
    if (c == '~' || c == '/Users/nick') return '';
    if (c.startsWith('~/')) return c.substring(2);
    if (c.startsWith('/Users/nick/')) return c.substring('/Users/nick/'.length);
    return null;
  }

  Future<Map<String, dynamic>> call(String machineId, String method, Map<String, dynamic> params) async {
    calls.add(params);
    final base = _belowHome(params['cwd'] as String);
    final sub = params['path'] as String;
    final full = base == null ? null : (sub.isEmpty ? base : (base.isEmpty ? sub : '$base/$sub'));
    final children = full == null ? null : tree[full];
    if (children == null) return {'error': 'path_not_found'};
    return {
      'entries': [for (final name in children) {'name': name, 'type': 'dir'}],
    };
  }
}

class _Saved {
  String? projectId;
  String? machineId;
  String? localPath;
}

/// The open sheet; [result] is what it returned once it closes.
class _Sheet {
  ProjectLocationResult? result;
}

Future<_Sheet> _open(
  WidgetTester tester, {
  required Map<String, dynamic> project,
  required _FakeMachine machine,
  Map<String, dynamic> target = _mini,
  List<Map<String, dynamic>> machines = const [_mini, _book, _cloud],
  Set<String> online = const {'mini', 'book'},
  _Saved? saved,
}) async {
  tester.view.physicalSize = const Size(402.0, 874.0);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  final sheet = _Sheet();
  await tester.pumpWidget(
    MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Scaffold(
        body: Builder(
          builder: (context) => ElevatedButton(
            onPressed: () async {
              sheet.result = await showSetProjectLocationSheet(
                context: context,
                project: project,
                machine: target,
                machines: machines,
                isOnline: (m) => online.contains((m as Map)['machine_id']),
                call: machine.call,
                save: (projectId, machineId, localPath) async {
                  saved
                    ?..projectId = projectId
                    ..machineId = machineId
                    ..localPath = localPath;
                  return {...project, 'directories': [...project['directories'] as List, {'machine_id': machineId, 'local_path': localPath}]};
                },
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  // Let the folder check's debounce run out and its answer land.
  await tester.pump(const Duration(milliseconds: 400));
  await tester.pumpAndSettle();
  return sheet;
}

Finder get _setLocation => find.text('Set up');

bool _enabled(WidgetTester tester) {
  final button = tester.widget<ElevatedButton>(find.ancestor(of: _setLocation, matching: find.byType(ElevatedButton)));
  return button.onPressed != null;
}

void main() {
  testWidgets("starts from the project's folder on another machine and saves it once found", (tester) async {
    final machine = _FakeMachine({'': ['code'], 'code': ['app'], 'code/app': ['src']});
    final saved = _Saved();
    final sheet = await _open(
      tester,
      project: _project([{'machine_id': 'cloud', 'local_path': '/home/nick/code/app'}]),
      machine: machine,
      saved: saved,
    );
    expect(find.text('Set up app on mini'), findsOneWidget);
    expect(find.widgetWithText(TextField, '~/code/app'), findsOneWidget);
    expect(find.text('Found on mini.'), findsOneWidget);
    expect(find.text("On cloud it's in /home/nick/code/app."), findsOneWidget);
    expect(_enabled(tester), isTrue);

    await tester.tap(_setLocation);
    await tester.pumpAndSettle();
    expect(saved.projectId, 'p1');
    expect(saved.machineId, 'mini');
    expect(saved.localPath, '~/code/app');
    expect(find.text('Set up app on mini'), findsNothing);
    expect(sheet.result?.machineId, 'mini');
    expect(sheet.result?.path, '~/code/app');
    // The project as the server returned it, now linked on mini too.
    expect((sheet.result?.project?['directories'] as List).length, 2);
  });

  testWidgets('a wrong guess is a soft hint, a typed missing folder an error; neither saves', (tester) async {
    final machine = _FakeMachine({'': ['src'], 'src': ['app'], 'src/app': []});
    await _open(
      tester,
      project: _project([{'machine_id': 'cloud', 'local_path': '~/code/app'}]),
      machine: machine,
    );
    expect(find.text("It isn't at the same path on mini. Browse or type where it is."), findsOneWidget);
    expect(_enabled(tester), isFalse);

    await tester.enterText(find.byType(TextField), '~/code/other');
    await tester.pump();
    expect(find.text('Looking on mini…'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(find.text("There's no folder at this path on mini."), findsOneWidget);
    expect(_enabled(tester), isFalse);

    // Typed as an absolute path under the home: found, and saved as ~/….
    await tester.enterText(find.byType(TextField), '/Users/nick/src/app');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(find.text('Found on mini.'), findsOneWidget);
    expect(_enabled(tester), isTrue);
  });

  testWidgets('saves a folder typed under the home in its ~/ form', (tester) async {
    final machine = _FakeMachine({'': ['src'], 'src': ['app'], 'src/app': []});
    final saved = _Saved();
    await _open(tester, project: _project([]), machine: machine, saved: saved);
    // No folder anywhere else: nothing to start from.
    expect(find.widgetWithText(TextField, '~/projects/my-app'), findsOneWidget);
    expect(_enabled(tester), isFalse);

    await tester.enterText(find.byType(TextField), '/Users/nick/src/app/');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    await tester.tap(_setLocation);
    await tester.pumpAndSettle();
    expect(saved.localPath, '~/src/app');
  });

  testWidgets("browses the machine's home, opening beside the guess", (tester) async {
    final machine = _FakeMachine({
      '': ['code', 'src'],
      'code': ['other'],
      'src': ['app', 'web'],
      'src/app': [],
      'src/web': ['.cache', 'packages'],
    });
    await _open(
      tester,
      project: _project([{'machine_id': 'cloud', 'local_path': '~/code/app'}]),
      machine: machine,
    );
    await tester.tap(find.byTooltip('Browse'));
    await tester.pumpAndSettle();
    // The guess's parent: ~/code.
    expect(find.text('other'), findsOneWidget);

    await tester.tap(find.text('~').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Open src'));
    await tester.pumpAndSettle();
    // Tapping a folder selects it; the field waits for "Use this folder".
    await tester.tap(find.text('web'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextField, '~/code/app'), findsOneWidget);
    expect(find.byIcon(Icons.check_rounded), findsOneWidget);

    // Its arrow opens it: hidden folders are left out.
    await tester.tap(find.byTooltip('Open web'));
    await tester.pumpAndSettle();
    expect(find.text('packages'), findsOneWidget);
    expect(find.text('.cache'), findsNothing);

    // Nothing selected in there: the open folder is the choice.
    await tester.tap(find.text('Use this folder'));
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextField, '~/src/web'), findsOneWidget);
    expect(find.text('Use this folder'), findsNothing);
    expect(find.text('Found on mini.'), findsOneWidget);
  });

  testWidgets('offers an online machine that already has the project instead', (tester) async {
    final sheet = await _open(
      tester,
      project: _project([
        {'machine_id': 'cloud', 'local_path': '/srv/app'},
        {'machine_id': 'book', 'local_path': '~/code/app'},
      ]),
      machine: _FakeMachine({}),
    );

    // Cloud is offline, so the book is the one offered.
    expect(find.text('Use cloud instead'), findsNothing);
    await tester.tap(find.text('Use book instead'));
    await tester.pumpAndSettle();
    expect(sheet.result?.machineId, 'book');
    expect(sheet.result?.path, '~/code/app');
    // Nothing was saved.
    expect(sheet.result?.project, isNull);
  });

  testWidgets('an offline machine is not checked or browsed, and still saves', (tester) async {
    final machine = _FakeMachine({});
    final saved = _Saved();
    await _open(
      tester,
      project: _project([{'machine_id': 'book', 'local_path': '~/code/app'}]),
      machine: machine,
      online: const {'book'},
      saved: saved,
    );
    expect(find.text("mini is offline, so this folder can't be checked."), findsOneWidget);
    expect(find.byTooltip('Browse'), findsNothing);
    expect(machine.calls, isEmpty);
    await tester.tap(_setLocation);
    await tester.pumpAndSettle();
    expect(saved.localPath, '~/code/app');
  });
}
