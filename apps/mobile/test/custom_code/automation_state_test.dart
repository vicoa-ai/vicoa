// The answers must match the web dashboard's
// apps/web/app/dashboard/automation/lib/state.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/automation_utils.dart';

Map<String, dynamic> _automation(
  String id, {
  String kind = 'once',
  bool enabled = false,
  String? nextRunAt,
  String? lastRunAt,
  String? lastRunStatus,
}) =>
    {
      'id': id,
      'schedule_kind': kind,
      'enabled': enabled,
      'next_run_at': nextRunAt,
      'last_run_at': lastRunAt,
      'last_run_status': lastRunStatus,
      'timezone': 'UTC',
      if (kind == 'recurring') 'frequency': {'kind': 'daily', 'time': '09:00'},
    };

const _future = '2099-01-01T09:00:00Z';

void main() {
  group('automationState', () {
    test('a fired one-time automation is completed', () {
      // What the scheduler leaves: disabled, no fire time.
      expect(automationState(_automation('a')), 'completed');
    });

    test('so is one an older app resumed, enabled with no fire time', () {
      expect(automationState(_automation('a', enabled: true)), 'completed');
    });

    test('a one-time automation with a fire time is active or paused', () {
      expect(
          automationState(_automation('a', enabled: true, nextRunAt: _future)),
          'active');
      expect(
          automationState(_automation('a', enabled: false, nextRunAt: _future)),
          'paused');
    });

    test('a recurring automation is never completed', () {
      expect(
          automationState(_automation('a', kind: 'recurring', enabled: true)),
          'active');
      expect(
          automationState(_automation('a', kind: 'recurring', enabled: false)),
          'paused');
      expect(
          isAutomationCompleted(_automation('a', kind: 'recurring')), isFalse);
    });
  });

  group('automationCompletedOutcome', () {
    test('names how the one run went, "ran" when nothing went wrong', () {
      for (final (status, outcome) in [
        ('failed', 'failed'),
        ('missed_offline', 'missed_offline'),
        ('skipped', 'skipped'),
        ('fired', 'ran'),
        (null, 'ran'),
      ]) {
        expect(
            automationCompletedOutcome(_automation('a', lastRunStatus: status)),
            outcome,
            reason: '$status');
      }
    });

    test('a failed or missed run did not run; a skipped one is not flagged',
        () {
      expect(
          automationCompletedDidNotRun(
              _automation('a', lastRunStatus: 'failed')),
          isTrue);
      expect(
          automationCompletedDidNotRun(
              _automation('a', lastRunStatus: 'missed_offline')),
          isTrue);
      expect(
          automationCompletedDidNotRun(
              _automation('a', lastRunStatus: 'skipped')),
          isFalse);
      expect(
          automationCompletedDidNotRun(
              _automation('a', lastRunStatus: 'fired')),
          isFalse);
      expect(automationCompletedDidNotRun(_automation('a')), isFalse);
    });
  });

  group('completedAutomationsLast', () {
    test('live rows first, then completed ones, each in the order it had', () {
      final rows = [
        _automation('done-1'),
        _automation('live-1', enabled: true, nextRunAt: _future),
        _automation('done-2', enabled: true),
        _automation('paused-1', kind: 'recurring'),
        _automation('live-2', kind: 'recurring', enabled: true),
      ];
      expect(completedAutomationsLast(rows).map(automationId),
          ['live-1', 'paused-1', 'live-2', 'done-1', 'done-2']);
    });
  });

  group('automationEditBody', () {
    test('saving a new time on a completed automation turns it on', () {
      final completed = _automation('a', lastRunAt: '2026-12-01T09:00:00Z');
      final draft = automationToDraft(completed);
      expect(draft.repeat, 'once');
      expect(draft.runAt, isNull);
      expect(draft.isComplete, isFalse);
      draft.runAt = DateTime.utc(2099, 1, 2, 10);

      final body = automationEditBody(
          completed, {'title': 'Nightly', ...draft.toScheduleApi()});
      expect(body['enabled'], isTrue);
      expect(body['schedule_kind'], 'once');
      expect(body['run_at'], '2099-01-02T10:00:00.000Z');
    });

    test('so does saving one an older app resumed', () {
      final body = automationEditBody(_automation('a', enabled: true),
          {'schedule_kind': 'once', 'run_at': _future});
      expect(body['enabled'], isTrue);
    });

    test('saving a paused or active automation leaves enabled alone', () {
      final paused = _automation('a', kind: 'recurring');
      final body =
          automationEditBody(paused, automationToDraft(paused).toScheduleApi());
      expect(body.containsKey('enabled'), isFalse);

      final pausedOnce = _automation('b', nextRunAt: _future);
      expect(
          automationEditBody(
                  pausedOnce, automationToDraft(pausedOnce).toScheduleApi())
              .containsKey('enabled'),
          isFalse);
    });
  });
}
