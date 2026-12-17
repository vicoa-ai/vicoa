import 'dart:async';

import 'package:flutter/foundation.dart';

import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/session_liveness.dart' show SessionLiveness;
import '/pages/agent_chat/components/chat_usage_indicator.dart';
import 'global_usage.dart';

/// Plan usage shared by Home's icon, the usage sheet and the settings page, so
/// each machine is asked once. A failed fetch keeps the last reading: one a few
/// minutes old is more use than one that blinks out.
class GlobalUsageSource extends ChangeNotifier {
  GlobalUsageSource({required UsageRpcCaller call, DateTime Function() now = DateTime.now, DateTime Function() asOf = _listsAsOf})
      : _call = call,
        _now = now,
        _asOf = asOf;

  static final GlobalUsageSource instance =
      GlobalUsageSource(call: (machineId, method, params) => actions.VicoaWsClient.instance.callRpc(machineId, method, params));

  static DateTime _listsAsOf() => SessionLiveness.instance.asOf;

  static const Duration _pollEvery = Duration(minutes: 5);
  static const Duration _returnAfter = Duration(minutes: 2);
  static const Duration _refreshAfter = Duration(seconds: 30);

  final UsageRpcCaller _call;
  final DateTime Function() _now;
  final DateTime Function() _asOf;

  List<dynamic> _machines = const [];
  Map<String, UsageTarget> _targets = const {};
  final Map<String, ProviderUsageReport> _reports = {};
  List<ProviderUsageGroup> _groups = const [];
  DateTime? _lastFullFetch;
  int _fetches = 0;
  int _readers = 0;
  bool _notifying = false;
  bool _settled = false;
  bool _disposed = false;

  List<ProviderUsageGroup> get groups => _groups;
  bool get fetching => _fetches > 0;

  /// Every machine asked so far has answered or failed, at least once.
  bool get settled => _settled;

  void setMachines(List<dynamic> machines) {
    _machines = machines;
    _sync();
  }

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

  /// No minimum age: a daemon answers from its own 30 s cache, so repeated taps
  /// don't reach the provider.
  void refreshNow() => _refreshAll(Duration.zero);

  void _refreshAll(Duration minAge) {
    _sync();
    final last = _lastFullFetch;
    if (_targets.isEmpty || fetching || (last != null && _now().difference(last) < minAge)) return;
    unawaited(_fetch(_targets.values.toList()));
  }

  // No frame says a machine went offline (its heartbeat just ages out), so every
  // call checks again.
  void _sync() {
    if (_readers == 0) return;
    final asked = _targets;
    _targets = {for (final t in usageTargets(_machines, now: _asOf())) t.key: t};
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
    if (_fetches == 0) _settled = true;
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
