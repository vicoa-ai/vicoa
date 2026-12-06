/// Holds a notification tap until the app can act on it.
///
/// A tap that launches the app (cold start) is read while `main()` is still
/// running: there is no navigator yet, the launch splash is up and the signed-in
/// user has not been restored, so navigating then does nothing. The gate
/// delivers a tap at once when [isReady] holds. Otherwise it keeps the latest
/// one and delivers it on the next [retry] that finds the app ready; the caller
/// retries whenever the signed-in shell mounts, so there is no polling. A tap
/// older than [ttl] by then is dropped, so signing in long after tapping does
/// not open a stale page.
class NotificationTapGate {
  NotificationTapGate({
    required this.isReady,
    required this.deliver,
    this.ttl = const Duration(minutes: 1),
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  final bool Function() isReady;
  final void Function(Map<String, dynamic> data) deliver;
  final Duration ttl;
  final DateTime Function() _now;

  Map<String, dynamic>? _pending;
  DateTime? _pendingSince;

  bool get hasPending => _pending != null;

  void handle(Map<String, dynamic> data) {
    if (isReady()) {
      _pending = null;
      deliver(data);
      return;
    }
    _pending = data;
    _pendingSince = _now();
  }

  void retry() {
    final pending = _pending;
    final since = _pendingSince;
    if (pending == null || since == null) return;
    if (_now().difference(since) > ttl) {
      _pending = null;
      return;
    }
    if (!isReady()) return;
    _pending = null;
    deliver(pending);
  }
}
