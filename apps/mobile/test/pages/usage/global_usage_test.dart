import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/pages/agent_chat/components/chat_usage_indicator.dart';
import 'package:vicoa/pages/usage/global_usage.dart';

import 'usage_fixtures.dart';

UsageReading reading(String machineId, Map<String, double> windows,
        {String provider = 'claude', String? name, String? key, String? label, String? plan, Map<String, String> resets = const {}}) =>
    (
      target: UsageTarget(machineId: machineId, machineName: name ?? machineId, provider: provider),
      report: ProviderUsageReport(
        windows: [
          for (final e in windows.entries) UsageWindow.fromRaw(windowJson(e.key, e.value, resetsAt: resets[e.key]))!,
        ],
        account: ProviderUsageAccount(key: key, label: label, plan: plan),
      ),
    );

Map<String, double> percents(Iterable<UsageWindow> windows) => {for (final w in windows) w.id: w.usedPct};

void main() {
  group('usageTargets', () {
    List<String> keys(List<dynamic> machines) => [for (final t in usageTargets(machines)) t.key];

    test('asks each online machine about the providers it has installed, in display order', () {
      expect(
        keys([
          machine('alpha', agents: ['copilot', 'codex', 'claude', 'opencode']),
          machine('beta', agents: ['codex']),
        ]),
        ['alpha:claude', 'alpha:codex', 'alpha:copilot', 'beta:codex'],
      );
    });

    test('skips an offline machine', () {
      expect(keys([machine('alpha', heartbeat: DateTime.now().subtract(const Duration(seconds: 95)))]), isEmpty);
    });

    test('asks a daemon without the capability about Claude only', () {
      expect(keys([machine('old', agents: ['claude', 'codex'], capabilities: const [])]), ['old:claude']);
    });

    test('asks nothing of a machine that never published its agents', () {
      expect(keys([machine('alpha')..['metadata'] = <String, dynamic>{}]), isEmpty);
    });
  });

  group('groupUsage', () {
    test('machines signed in to one account are one entry at the higher percents', () {
      final groups = groupUsage([
        reading('alpha', {'session': 20, 'weekly': 60}, key: 'a', label: 'ada@example.com'),
        reading('beta', {'session': 45, 'weekly': 10}, key: 'a', plan: 'Max 5x'),
      ]);
      final account = groups.single.accounts.single;
      expect(percents(account.windows), {'session': 45, 'weekly': 60});
      expect(account.machineIds, ['alpha', 'beta']);
      expect(account.info.label, 'ada@example.com');
      expect(account.info.plan, 'Max 5x');
    });

    test('a window only one machine of the account reports is kept, whichever machine is read first', () {
      final older = reading('alpha', {'session': 20, 'weekly': 60}, key: 'a');
      final newer = reading('beta', {'session': 45, 'weekly': 60, 'fable_weekly': 100}, key: 'a');
      for (final readings in [[older, newer], [newer, older]]) {
        expect(percents(groupUsage(readings).single.accounts.single.windows), {'session': 45, 'weekly': 60, 'fable_weekly': 100});
      }
    });

    test('two accounts stay apart even with the same numbers, tightest first', () {
      final same = groupUsage([
        reading('alpha', {'session': 20}, key: 'a'),
        reading('beta', {'session': 20}, key: 'b'),
      ]);
      expect(same.single.accounts, hasLength(2));

      final apart = groupUsage([
        reading('alpha', {'session': 20}, key: 'a'),
        reading('beta', {'session': 70}, key: 'b'),
      ]);
      expect([for (final a in apart.single.accounts) a.info.key], ['b', 'a']);
    });

    test('a daemon that names no account is matched by its numbers', () {
      const reset = '2026-08-19T21:00:00Z', soonAfter = '2026-08-19T21:01:00Z', later = '2026-08-19T21:05:00Z';
      int accounts(UsageReading a, UsageReading b) => groupUsage([a, b]).single.accounts.length;

      expect(
        accounts(
          reading('alpha', {'session': 20}, key: 'a', resets: {'session': reset}),
          reading('beta', {'session': 22}, resets: {'session': soonAfter}),
        ),
        1,
      );
      expect(
        accounts(
          reading('alpha', {'session': 20}, resets: {'session': reset}),
          reading('beta', {'session': 20}, resets: {'session': later}),
        ),
        2,
      );
      expect(
        accounts(
          reading('alpha', {'monthly': 20}, provider: 'copilot', resets: {'monthly': reset}),
          reading('beta', {'monthly': 60}, provider: 'copilot', resets: {'monthly': reset}),
        ),
        2,
      );
      expect(accounts(reading('alpha', {'session': 20}), reading('beta', {'session': 20, 'weekly': 5})), 2);
      expect(accounts(reading('alpha', {'session': 20}), reading('beta', {'session': 20}, resets: {'session': reset})), 2);
    });

    test('two machines with one name are named once', () {
      final groups = groupUsage([
        reading('alpha', {'session': 20}, key: 'a', name: 'laptop'),
        reading('beta', {'session': 20}, key: 'a', name: 'laptop'),
      ]);
      expect(groups.single.accounts.single.machineNames, ['laptop']);
    });

    test('providers come in display order and one nobody reported is absent', () {
      final groups = groupUsage([
        reading('alpha', {'monthly': 5}, provider: 'copilot'),
        reading('alpha', {'session': 5}),
      ]);
      expect([for (final g in groups) g.provider], ['claude', 'copilot']);
    });
  });

  group('the icon', () {
    final groups = groupUsage([
      reading('alpha', {'session': 20, 'weekly': 60}, key: 'a'),
      reading('beta', {'session': 45, 'weekly': 10}, key: 'b'),
      reading('alpha', {'session': 5, 'weekly': 3}, provider: 'codex'),
    ]);

    test('defaults to the 5-hour window of the first provider, not the fullest one', () {
      expect(defaultHomeWindow(groups, firstFetchDone: true), 'claude:session');
      expect(defaultHomeWindow(groups, firstFetchDone: false), 'claude:session');
      expect(defaultHomeWindow([], firstFetchDone: true), isNull);
    });

    test('waits for Claude before picking another provider', () {
      final codex = groupUsage([reading('alpha', {'weekly': 3}, provider: 'codex')]);
      expect(defaultHomeWindow(codex, firstFetchDone: false), isNull);
      expect(defaultHomeWindow(codex, firstFetchDone: true), 'codex:weekly');
    });

    test('reads the chosen window at the higher of two accounts', () {
      expect(usageWindowFor(groups, 'claude:session')!.usedPct, 45.0);
      expect(usageWindowFor(groups, 'claude:weekly')!.usedPct, 60.0);
      expect(usageWindowFor(groups, 'copilot:premium'), isNull);
    });

    test('is running out under 20% left', () {
      expect([usageRunningOut(80), usageRunningOut(80.5)], [false, true]);
    });
  });

  test('usagePercent counts up or down', () {
    expect(usagePercent(37.6, left: false), 38);
    expect(usagePercent(37.6, left: true), 62);
  });
}
