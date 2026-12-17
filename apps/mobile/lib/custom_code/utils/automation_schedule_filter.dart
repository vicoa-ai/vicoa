// Dart port of the web's `automation/lib/schedule-filter.ts`.

import 'automation_utils.dart';

enum ScheduleFilter {
  all,
  once,
  recurring,
  minutely,
  hourly,
  daily,
  weekly,
  monthly,
  custom,
}

const List<ScheduleFilter> kRecurringOptions = [
  ScheduleFilter.minutely,
  ScheduleFilter.hourly,
  ScheduleFilter.daily,
  ScheduleFilter.weekly,
  ScheduleFilter.monthly,
  ScheduleFilter.custom,
];

bool _isRecurring(dynamic a) => automationScheduleKind(a) == 'recurring';

bool _isCustom(dynamic a) =>
    _isRecurring(a) && automationFrequency(a)?['kind'] == 'custom';

ScheduleFilter? scheduleCadence(dynamic a) {
  if (!_isRecurring(a)) return null;
  final frequency = automationFrequency(a);
  return switch (_isCustom(a) ? frequency!['unit'] : frequency?['kind']) {
    'minutely' => ScheduleFilter.minutely,
    'hourly' => ScheduleFilter.hourly,
    'daily' || 'weekdays' => ScheduleFilter.daily,
    'weekly' => ScheduleFilter.weekly,
    'monthly' => ScheduleFilter.monthly,
    _ => null,
  };
}

bool matchesScheduleFilter(dynamic a, ScheduleFilter filter) =>
    switch (filter) {
      ScheduleFilter.all => true,
      ScheduleFilter.once => automationScheduleKind(a) == 'once',
      ScheduleFilter.recurring => _isRecurring(a),
      ScheduleFilter.custom => _isCustom(a),
      _ => scheduleCadence(a) == filter,
    };

List<ScheduleFilter> recurringOptions(
    List<dynamic> rows, ScheduleFilter picked) {
  final present = {
    for (final a in rows) scheduleCadence(a),
    if (rows.any(_isCustom)) ScheduleFilter.custom,
    picked,
  };
  return kRecurringOptions.where(present.contains).toList();
}
