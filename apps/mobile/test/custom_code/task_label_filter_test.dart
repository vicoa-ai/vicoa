// Spec for the Tasks list's Labels filter (the web's rules, task-views.ts).
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/task_label_filter.dart';
import 'package:vicoa/custom_code/utils/task_utils.dart' as tutils;

Map<String, dynamic> _label(String id, String name) => {'id': id, 'name': name, 'color': '#ef4444'};

Map<String, dynamic> _task(String id, List<Map<String, dynamic>> labels) => {'id': id, 'labels': labels};

final _bug = _label('l-bug', 'bug');
final _docs = _label('l-docs', 'docs');
final _ui = _label('l-ui', 'UI');

List<String> _ids(List<dynamic> rows) => rows.map((r) => r['id'] as String).toList();

void main() {
  group('taskLabelFilterOptions', () {
    test('adds a label found only on another person\'s task, once, sorted by name', () {
      final options = taskLabelFilterOptions([_ui, _bug], [
        _task('t1', [_bug, _docs]),
        _task('t2', [_docs]),
      ]);
      expect(options.map(tutils.labelId).toList(), ['l-bug', 'l-docs', 'l-ui']);
    });

    test('keeps the own list\'s copy of a label also found on a task', () {
      final stale = {..._bug, 'name': 'bug (old name)'};
      expect(taskLabelFilterOptions([_bug], [_task('t1', [stale])]), [_bug]);
    });

    test('skips entries with no id and tasks with no labels', () {
      final options = taskLabelFilterOptions([_bug, {'name': 'no id'}, null], [
        {'id': 't1'},
        {'id': 't2', 'labels': null},
        'not a task',
      ]);
      expect(options, [_bug]);
    });
  });

  group('activeTaskLabelFilter', () {
    test('drops ids whose label no longer exists', () {
      expect(activeTaskLabelFilter(['l-bug', 'l-gone'], [_bug, _docs]), {'l-bug'});
    });

    test('every pick gone leaves no filter', () {
      expect(activeTaskLabelFilter(['l-gone'], [_bug]), isEmpty);
    });
  });

  group('taskMatchesLabels', () {
    test('no picks keeps every task', () {
      expect(taskMatchesLabels(_task('t1', []), {}), isTrue);
      expect(taskMatchesLabels({'id': 't2'}, {}), isTrue);
    });

    test('a task carrying any picked label passes', () {
      final picked = {'l-bug', 'l-docs'};
      expect(taskMatchesLabels(_task('t1', [_docs]), picked), isTrue);
      expect(taskMatchesLabels(_task('t2', [_ui, _bug]), picked), isTrue);
      expect(taskMatchesLabels(_task('t3', [_ui]), picked), isFalse);
      expect(taskMatchesLabels(_task('t4', []), picked), isFalse);
    });
  });

  test('a deleted label\'s pick never empties the list by itself', () {
    final tasks = [
      _task('t1', [_bug]),
      _task('t2', [_docs]),
    ];
    final options = taskLabelFilterOptions([_bug, _docs], tasks);
    final active = activeTaskLabelFilter(['l-gone'], options);
    expect(_ids(tasks.where((t) => taskMatchesLabels(t, active)).toList()), ['t1', 't2']);
  });
}
