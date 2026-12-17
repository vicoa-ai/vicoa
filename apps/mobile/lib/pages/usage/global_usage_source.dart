import 'dart:async';

import 'package:flutter/foundation.dart';

import '/custom_code/actions/index.dart' as actions;
import '/pages/agent_chat/components/chat_usage_indicator.dart';
import 'global_usage.dart';

/// Plan usage for every provider on every online machine, shared by Home's
/// line, the usage sheet and the settings page so each machine is asked once.
/// It asks only while a reader is mounted (see `UsageReader`):
///
///  - a target it has not asked yet (first load, a machine came online, an
///    agent was installed) right away;
///  - every target every 5 minutes while a reader is on screen ([poll]), and
///    once 2 minutes have passed on coming back to one ([onReturn]);
///  - once 30 seconds have passed on opening the sheet or the settings page and
///    on pull to refresh ([refresh]).
///
/// A fetch that comes back empty (machine unreachable, the provider's API
/// refused) keeps the last reading: one a few minutes old is more use than a
/// line that blinks out.
class GlobalUsageSource extends ChangeNotifier {
  GlobalUsageSource({required UsageRpcCaller call, DateTime Function() now = DateTime.now})
      : _call = call,
        _now = now;

  static final GlobalUsageSource instance =
      GlobalUsageSource(call: (machineId, method, params) => actions.VicoaWsClient.instance.callRpc(machineId, method, params));

  static const Duration _pollEvery = Duration(minutes: 5);
  static const Duration _returnAfter = Duration(minutes: 2);
  static const Duration _refreshAfter = Duration(seconds: 30);

  final UsageRpcCaller _call;
  final DateTime Function() _now;

  List<dynamic> _machines = const [];
  Map<String, UsageTarget> _targets = const {};
  final Map<String, ProviderUsageReport> _reports = {};
  List<ProviderUsageGroup> _groups = const [];
  DateTime? _lastFullFetch;
  int _fetches = 0;
  int _readers = 0;
  bool _notifying = false;
  bool _disposed = false;

  List<ProviderUsageGroup> get groups => _groups;
  bool get fetching => _fetches > 0;

  /// The user's machines, as Home last fetched or merged them.
  void setMachines(List<dynamic> machines) {
    _machines = machines;
    _sync();
  }

  /// Counts one more reader; the returned function takes it back.
  VoidCallback addReader() {
    _readers += 1;
    _sync();
    return () {
      _readers -= 1;
      if (_readers == 0) _targets = const {};
    };
  }

  void poll() => _refreshAll(_pollEvery);
  void onReturn() => _refreshAll(_returnAfter);
  void refresh() => _refreshAll(_refreshAfter);

  /// The refresh button. A daemon answers from its own 30 s cache, so repeated
  /// taps don't reach the provider.
  void refreshNow() => _refreshAll(Duration.zero);

  void _refreshAll(Duration minAge) {
    _sync();
    final last = _lastFullFetch;
    if (_targets.isEmpty || fetching || (last != null && _now().difference(last) < minAge)) return;
    unawaited(_fetch(_targets.values.toList()));
  }

  // No frame says a machine went offline: its heartbeat just ages out. Callers
  // come by at least every 15 s while a reader is on screen, which drops it.
  void _sync() {
    if (_readers == 0) return;
    final asked = _targets;
    _targets = {for (final t in usageTargets(_machines, now: _now())) t.key: t};
    _reports.removeWhere((key, _) => !_targets.containsKey(key));
    _regroup();
    final unasked = [for (final t in _targets.values) if (!asked.containsKey(t.key)) t];
    if (unasked.isNotEmpty) unawaited(_fetch(unasked));
  }

  Future<void> _fetch(List<UsageTarget> targets) async {
    if (targets.length == _targets.length) _lastFullFetch = _now();
    _fetches += 1;
    _notify();
    await Future.wait(targets.map((target) async {
      final report = await fetchProviderUsage(call: _call, machineId: target.machineId, provider: target.provider);
      if (report == null || !_targets.containsKey(target.key)) return;
      _reports[target.key] = report;
      _regroup();
    }));
    _fetches -= 1;
    _notify();
  }

  void _regroup() {
    _groups = groupUsage([
      for (final target in _targets.values)
        if (_reports[target.key] case final report?) (target: target, report: report),
    ]);
    _notify();
  }

  // Never in the caller's stack: readers join, and Home sets its machines, from
  // `initState`, where a listener must not rebuild.
  void _notify() {
    if (_notifying) return;
    _notifying = true;
    scheduleMicrotask(() {
      _notifying = false;
      if (!_disposed) notifyListeners();
    });
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
