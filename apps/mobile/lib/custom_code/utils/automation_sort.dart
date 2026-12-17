// Dart port of the web's `automation/lib/sort.ts`.

import 'package:collection/collection.dart' show mergeSort;

import 'automation_utils.dart';

enum AutomationSortField {
  /// The order the server returns: the one dragged on the web.
  manual('position'),
  nextRun('next_run_at'),
  createdDate('created_at');

  const AutomationSortField(this.jsonValue);

  final String jsonValue;
}

class AutomationSort {
  const AutomationSort({
    this.field = AutomationSortField.manual,
    this.descending = false,
  });

  final AutomationSortField field;

  final bool descending;

  factory AutomationSort.fromJson(Object? json) {
    if (json is! Map) return const AutomationSort();
    for (final field in AutomationSortField.values) {
      if (field.jsonValue == json['sortBy']) {
        return AutomationSort(
            field: field, descending: json['sortDirection'] == 'desc');
      }
    }
    return const AutomationSort();
  }

  Map<String, dynamic> toJson() => {
        'sortBy': field.jsonValue,
        'sortDirection': descending ? 'desc' : 'asc',
      };
}

int _ms(DateTime? at) => at?.millisecondsSinceEpoch ?? 0;

int _newestFirst(dynamic a, dynamic b) =>
    _ms(automationCreatedAt(b)).compareTo(_ms(automationCreatedAt(a)));

int? _nextFire(dynamic a) => automationEnabled(a)
    ? automationNextRunAt(a)?.millisecondsSinceEpoch
    : null;

/// By next run, paused rows follow those that will run in both directions:
/// having no next run isn't "soon".
List<dynamic> sortAutomations(List<dynamic> rows, AutomationSort sort) {
  final live = rows.where((a) => !isAutomationCompleted(a)).toList();
  final done = rows.where(isAutomationCompleted).toList();
  if (sort.field == AutomationSortField.manual) return [...live, ...done];

  final sign = sort.descending ? -1 : 1;
  int byNextRun(dynamic a, dynamic b) {
    final an = _nextFire(a), bn = _nextFire(b);
    if (an == null || bn == null) {
      return an == bn ? _newestFirst(a, b) : (an == null ? 1 : -1);
    }
    final order = sign * an.compareTo(bn);
    return order != 0 ? order : _newestFirst(a, b);
  }

  // `List.sort` isn't stable, so rows that tie could swap places on a rebuild.
  mergeSort<dynamic>(
    live,
    compare: sort.field == AutomationSortField.nextRun
        ? byNextRun
        : (a, b) => sign * _newestFirst(b, a),
  );
  mergeSort<dynamic>(done, compare: (a, b) {
    final order =
        _ms(automationLastRunAt(b)).compareTo(_ms(automationLastRunAt(a)));
    return order != 0 ? order : _newestFirst(a, b);
  });
  return [...live, ...done];
}
