/// Plan usage across every online machine: which (machine, provider) pairs to
/// ask, how the answers fold into one entry per account, and what Home's line
/// shows. The Dart twin of the web's `apps/web/lib/global-usage.ts`; keep the
/// two in step. `global_usage_source.dart` does the fetching.
library;

import '/custom_code/utils/machine_utils.dart' as machine_utils;
import '/custom_code/utils/session_liveness.dart' show isHeartbeatFresh;
import '/pages/agent_chat/components/chat_usage_indicator.dart';

/// Who to ask: one online machine and one provider installed on it.
class UsageTarget {
  const UsageTarget({required this.machineId, required this.machineName, required this.provider});
  final String machineId;
  final String machineName;
  final String provider;

  String get key => '$machineId:$provider';
}

typedef UsageReading = ({UsageTarget target, ProviderUsageReport report});

/// Each online machine with each provider that has a fetcher and that its
/// daemon reports as installed. A daemon without the `provider-usage`
/// capability answers for Claude only.
List<UsageTarget> usageTargets(List<dynamic> machines, {DateTime? now}) {
  final targets = <UsageTarget>[];
  for (final machine in machines) {
    final id = machine_utils.machineId(machine);
    if (id == null || machine is! Map || !isHeartbeatFresh(machine['last_heartbeat_at'], now: now)) continue;
    final installed = machine_utils.parseAvailableAgents(machine);
    if (installed == null) continue;
    final asksEveryProvider = machine_utils.machineSupportsProviderUsage(machine);
    for (final provider in providersWithUsageFetcher) {
      if (installed[provider] != true) continue;
      if (provider != 'claude' && !asksEveryProvider) continue;
      targets.add(UsageTarget(machineId: id, machineName: machine_utils.machineDisplayName(machine), provider: provider));
    }
  }
  return targets;
}

// Short names ("Claude", not "Claude Code"): the limits belong to the
// account's plan, not to one CLI.
const Map<String, String> _providerLabels = {'claude': 'Claude', 'codex': 'Codex', 'copilot': 'Copilot'};

String usageProviderLabel(String provider) => _providerLabels[provider] ?? provider;

double _tightestOf(Iterable<UsageWindow> windows) => windows.fold(0.0, (max, w) => w.usedPct > max ? w.usedPct : max);

// A daemon too old to name its account is matched by its numbers: the same
// windows, each within these margins. Two daemons on one account can read a
// little apart because each caches its answer for 30 s on its own clock. Reset
// times alone won't do: every Copilot plan resets at the start of the month.
const double _pctTolerance = 3;
const Duration _resetTolerance = Duration(minutes: 2);

bool _readAlike(List<UsageWindow> a, List<UsageWindow> b) {
  if (a.length != b.length) return false;
  final byId = {for (final w in b) w.id: w};
  return a.every((w) {
    final other = byId[w.id];
    if (other == null || (w.usedPct - other.usedPct).abs() > _pctTolerance) return false;
    final resetA = w.resetsAt, resetB = other.resetsAt;
    if (resetA == null || resetB == null) return resetA == resetB;
    return resetA.difference(resetB).abs() <= _resetTolerance;
  });
}

/// One account as its machines report it: each window at the highest percent
/// any of them reported. Two machines can share a name, so [machineIds] is what
/// identifies the account in a list.
class UsageAccount {
  const UsageAccount({required this.machineIds, required this.machineNames, required this.info, required this.windows});

  UsageAccount._of(UsageReading reading)
      : machineIds = [reading.target.machineId],
        machineNames = [reading.target.machineName],
        info = reading.report.account,
        windows = reading.report.windows;

  final List<String> machineIds;
  final List<String> machineNames;
  final ProviderUsageAccount info;
  final List<UsageWindow> windows;

  double get tightest => _tightestOf(windows);

  bool _owns(ProviderUsageReport report) {
    final key = info.key, reported = report.account.key;
    return key != null && reported != null ? key == reported : _readAlike(windows, report.windows);
  }

  UsageAccount _with(UsageReading reading) {
    final other = reading.report.account;
    final reported = {for (final w in reading.report.windows) w.id: w};
    return UsageAccount(
      machineIds: [...machineIds, reading.target.machineId],
      machineNames: {...machineNames, reading.target.machineName}.toList(),
      info: ProviderUsageAccount(key: info.key ?? other.key, label: info.label ?? other.label, plan: info.plan ?? other.plan),
      windows: [
        for (final w in windows)
          if (reported[w.id] case final r? when r.usedPct > w.usedPct) r else w,
      ],
    );
  }
}

/// One provider's accounts, tightest first. Never empty.
class ProviderUsageGroup {
  const ProviderUsageGroup({required this.provider, required this.accounts});
  final String provider;
  final List<UsageAccount> accounts;

  /// Every window of the provider at the highest percent any account reports.
  List<UsageWindow> get highestWindows {
    final byId = <String, UsageWindow>{};
    for (final w in accounts.expand((a) => a.windows)) {
      final found = byId[w.id];
      if (found == null || w.usedPct > found.usedPct) byId[w.id] = w;
    }
    return byId.values.toList();
  }
}

/// Fold readings into one group per provider; a provider nobody reported is
/// absent.
List<ProviderUsageGroup> groupUsage(Iterable<UsageReading> readings) {
  final groups = <ProviderUsageGroup>[];
  for (final provider in providersWithUsageFetcher) {
    final accounts = <UsageAccount>[];
    for (final reading in readings) {
      if (reading.target.provider != provider || reading.report.windows.isEmpty) continue;
      final at = accounts.indexWhere((a) => a._owns(reading.report));
      if (at == -1) {
        accounts.add(UsageAccount._of(reading));
      } else {
        accounts[at] = accounts[at]._with(reading);
      }
    }
    if (accounts.isEmpty) continue;
    accounts.sort((a, b) => b.tightest.compareTo(a.tightest));
    groups.add(ProviderUsageGroup(provider: provider, accounts: accounts));
  }
  return groups;
}

// --- what Home's line shows ------------------------------------------------

/// One key for the window on every account of the provider.
String usageWindowKey(String provider, String windowId) => '$provider:$windowId';

/// [chosen] is the user's ticks; null (none yet) gives each provider its
/// tightest window, so the line works without any setup.
Set<String> homeWindowKeys(List<String>? chosen, List<ProviderUsageGroup> groups) {
  if (chosen != null) return chosen.toSet();
  return {
    for (final group in groups)
      usageWindowKey(group.provider, group.highestWindows.reduce((a, b) => b.usedPct > a.usedPct ? b : a).id),
  };
}

List<String> toggleHomeWindow(List<String>? chosen, List<ProviderUsageGroup> groups, String key) {
  final keys = homeWindowKeys(chosen, groups);
  if (!keys.remove(key)) keys.add(key);
  return keys.toList();
}

typedef UsageLineItem = ({String provider, List<UsageWindow> windows});

/// A provider on two accounts shows the higher of the two; the sheet has each
/// account.
List<UsageLineItem> usageLine(List<ProviderUsageGroup> groups, Set<String> keys) => [
      for (final group in groups)
        if (group.highestWindows.where((w) => keys.contains(usageWindowKey(group.provider, w.id))).toList() case final windows
            when windows.isNotEmpty)
          (provider: group.provider, windows: windows),
    ];

const Map<String, String> _shortLabels = {
  'Session': '5h',
  'Weekly': 'wk',
  'Monthly': 'mo',
  'Premium requests': 'prem',
  'Chat': 'chat',
};

String shortWindowLabel(String label) {
  const weekly = ' weekly';
  return _shortLabels[label] ?? (label.endsWith(weekly) ? label.substring(0, label.length - weekly.length) : label);
}

int usagePercent(double usedPct, {required bool left}) => (left ? 100 - usedPct : usedPct).round();
