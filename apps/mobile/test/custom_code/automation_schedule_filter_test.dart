// The cases of the web's `automation/lib/schedule-filter.test.ts`.
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/automation_schedule_filter.dart';

const _once = {'id': 'once', 'schedule_kind': 'once', 'frequency': null};

Map<String, dynamic> _recurring(Map<String, dynamic> frequency) =>
    {'id': 'rec', 'schedule_kind': 'recurring', 'frequency': frequency};

Map<String, dynamic> _custom(String unit, int interval) =>
    _recurring({'kind': 'custom', 'unit': unit, 'interval': interval});

final _daily = _recurring({'kind': 'daily', 'time': '09:00'});
final _hourly = _recurring({'kind': 'hourly', 'minute': 0});
final _weekly = _recurring({
  'kind': 'weekly',
  'weekdays': [1],
  'time': '09:00',
});

void main() {
  group('scheduleCadence', () {
    test('goes by how often every Repeat mode fires', () {
      expect(scheduleCadence(_hourly), ScheduleFilter.hourly);
      expect(scheduleCadence(_daily), ScheduleFilter.daily);
      expect(scheduleCadence(_recurring({'kind': 'weekdays', 'time': '09:00'})),
          ScheduleFilter.daily);
      expect(scheduleCadence(_weekly), ScheduleFilter.weekly);
      expect(scheduleCadence(_custom('minutely', 15)), ScheduleFilter.minutely);
      expect(scheduleCadence(_custom('hourly', 2)), ScheduleFilter.hourly);
      expect(scheduleCadence(_custom('daily', 3)), ScheduleFilter.daily);
      expect(scheduleCadence(_custom('weekly', 2)), ScheduleFilter.weekly);
      expect(scheduleCadence(_custom('monthly', 1)), ScheduleFilter.monthly);
    });

    test('is null for a one-time automation', () {
      expect(scheduleCadence(_once), isNull);
    });
  });

  group('matchesScheduleFilter', () {
    test('splits one-time from recurring', () {
      expect(matchesScheduleFilter(_once, ScheduleFilter.once), isTrue);
      expect(matchesScheduleFilter(_once, ScheduleFilter.recurring), isFalse);
      expect(matchesScheduleFilter(_daily, ScheduleFilter.recurring), isTrue);
      expect(matchesScheduleFilter(_daily, ScheduleFilter.once), isFalse);
    });

    test('narrows recurring to one cadence', () {
      expect(matchesScheduleFilter(_daily, ScheduleFilter.daily), isTrue);
      expect(matchesScheduleFilter(_daily, ScheduleFilter.weekly), isFalse);
      expect(matchesScheduleFilter(_once, ScheduleFilter.daily), isFalse);
    });

    test('a custom row matches Custom and its cadence', () {
      final everyThreeDays = _custom('daily', 3);
      expect(
          matchesScheduleFilter(everyThreeDays, ScheduleFilter.custom), isTrue);
      expect(
          matchesScheduleFilter(everyThreeDays, ScheduleFilter.daily), isTrue);
      expect(matchesScheduleFilter(_daily, ScheduleFilter.custom), isFalse);
      expect(matchesScheduleFilter(_once, ScheduleFilter.custom), isFalse);
    });

    test('lets everything through on all', () {
      expect(matchesScheduleFilter(_once, ScheduleFilter.all), isTrue);
      expect(matchesScheduleFilter(_daily, ScheduleFilter.all), isTrue);
    });
  });

  group('recurringOptions', () {
    final rows = [_once, _weekly, _hourly];

    test('offers only the cadences the rows have, shortest first', () {
      expect(recurringOptions(rows, ScheduleFilter.all),
          [ScheduleFilter.hourly, ScheduleFilter.weekly]);
    });

    test('offers Custom last, once a row is set up with it', () {
      expect(
          recurringOptions(
              [...rows, _custom('minutely', 30)], ScheduleFilter.all),
          [
            ScheduleFilter.minutely,
            ScheduleFilter.hourly,
            ScheduleFilter.weekly,
            ScheduleFilter.custom,
          ]);
    });

    test('keeps the picked option even when no row has it', () {
      expect(recurringOptions(rows, ScheduleFilter.monthly), [
        ScheduleFilter.hourly,
        ScheduleFilter.weekly,
        ScheduleFilter.monthly,
      ]);
      expect(recurringOptions(rows, ScheduleFilter.custom), [
        ScheduleFilter.hourly,
        ScheduleFilter.weekly,
        ScheduleFilter.custom,
      ]);
    });
  });
}
