// The cases of the web's `automation/lib/sort.test.ts`.
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/automation_sort.dart';
import 'package:vicoa/custom_code/utils/automation_utils.dart';

Map<String, dynamic> _row(
  String id, {
  bool enabled = true,
  String? nextRunAt,
  String createdAt = '2026-10-01T00:00:00Z',
}) =>
    {
      'id': id,
      'schedule_kind': 'recurring',
      'frequency': {'kind': 'daily', 'time': '09:00'},
      'enabled': enabled,
      'next_run_at': nextRunAt,
      'created_at': createdAt,
    };

Map<String, dynamic> _done(
  String id, {
  required String lastRunAt,
  required String createdAt,
}) =>
    {
      'id': id,
      'schedule_kind': 'once',
      'frequency': null,
      'enabled': false,
      'next_run_at': null,
      'last_run_at': lastRunAt,
      'last_run_status': 'fired',
      'created_at': createdAt,
    };

List<String> _ids(List<dynamic> rows) => rows.map(automationId).toList();

void main() {
  final rows = [
    _row('late',
        nextRunAt: '2026-11-05T00:00:00Z', createdAt: '2026-10-02T00:00:00Z'),
    _row('paused',
        enabled: false,
        nextRunAt: '2026-11-01T00:00:00Z',
        createdAt: '2026-10-06T00:00:00Z'),
    _row('soon',
        nextRunAt: '2026-11-02T00:00:00Z', createdAt: '2026-10-03T00:00:00Z'),
    _done('old-done',
        lastRunAt: '2026-10-05T00:00:00Z', createdAt: '2026-10-09T00:00:00Z'),
    _done('new-done',
        lastRunAt: '2026-10-12T00:00:00Z', createdAt: '2026-10-01T00:00:00Z'),
  ];

  List<String> sorted(AutomationSortField field,
          {bool descending = false, List<dynamic>? of}) =>
      _ids(sortAutomations(
          of ?? rows, AutomationSort(field: field, descending: descending)));

  group('sortAutomations', () {
    test('Manual keeps the order it got, completed rows last, either way', () {
      const expected = ['late', 'paused', 'soon', 'old-done', 'new-done'];
      expect(sorted(AutomationSortField.manual), expected);
      expect(sorted(AutomationSortField.manual, descending: true), expected);
    });

    test('next run ascending puts the soonest first', () {
      expect(sorted(AutomationSortField.nextRun),
          ['soon', 'late', 'paused', 'new-done', 'old-done']);
    });

    test('next run descending keeps a paused row after those that will run',
        () {
      expect(sorted(AutomationSortField.nextRun, descending: true),
          ['late', 'soon', 'paused', 'new-done', 'old-done']);
    });

    test('next run breaks ties newest first', () {
      final tied = [
        _row('a',
            nextRunAt: '2026-11-01T00:00:00Z',
            createdAt: '2026-10-01T00:00:00Z'),
        _row('b',
            nextRunAt: '2026-11-01T00:00:00Z',
            createdAt: '2026-10-03T00:00:00Z'),
      ];
      expect(sorted(AutomationSortField.nextRun, of: tied), ['b', 'a']);
      expect(sorted(AutomationSortField.nextRun, descending: true, of: tied),
          ['b', 'a']);
    });

    test('created date goes oldest first, descending newest first', () {
      expect(sorted(AutomationSortField.createdDate),
          ['late', 'soon', 'paused', 'new-done', 'old-done']);
      expect(sorted(AutomationSortField.createdDate, descending: true),
          ['paused', 'soon', 'late', 'new-done', 'old-done']);
    });

    test('rows that tie on everything keep their order', () {
      final tied = [
        for (var i = 0; i < 100; i++)
          _row('$i', nextRunAt: '2026-11-01T00:00:00Z'),
      ];
      for (final field in AutomationSortField.values) {
        expect(sorted(field, of: tied), _ids(tied), reason: field.name);
      }
    });

    test('does not change the list it was given', () {
      final before = _ids(rows);
      sorted(AutomationSortField.nextRun, descending: true);
      expect(_ids(rows), before);
    });
  });

  group('a saved sort', () {
    (AutomationSortField, bool) read(Object? json) {
      final sort = AutomationSort.fromJson(json);
      return (sort.field, sort.descending);
    }

    const manual = (AutomationSortField.manual, false);

    test('is read back as it was written', () {
      for (final field in AutomationSortField.values) {
        for (final descending in [false, true]) {
          final sort = AutomationSort(field: field, descending: descending);
          expect(read(sort.toJson()), (field, descending));
        }
      }
    });

    test('is ascending when the direction is missing or unknown', () {
      expect(read({'sortBy': 'created_at'}),
          (AutomationSortField.createdDate, false));
      expect(read({'sortBy': 'created_at', 'sortDirection': 'up'}),
          (AutomationSortField.createdDate, false));
    });

    test('is Manual when there is none, or it is junk or a field that is gone',
        () {
      expect(read(null), manual);
      expect(read('not json'), manual);
      expect(read(<String, dynamic>{}), manual);
      expect(read({'sortBy': 'title', 'sortDirection': 'desc'}), manual);
      expect(read({'sortBy': 3}), manual);
    });
  });
}
