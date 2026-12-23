import '/flutter_flow/flutter_flow_util.dart';
import '/flutter_flow/app_locale.dart';
import '/flutter_flow/custom_functions.dart' as functions;
import '/custom_code/actions/index.dart' as actions;
import '/auth/supabase_auth/auth_util.dart';
import 'home_widget.dart' show HomeWidget;
import 'checkout_branches.dart';
import 'checkout_pull_requests.dart';
import 'collapsed_groups.dart';
import 'instance_merge.dart';
import 'machine_sections.dart';
import '/custom_code/utils/machine_utils.dart' as machine_utils;
import '/custom_code/utils/session_liveness.dart' show SessionLiveness, isHeartbeatFresh;
import 'project_groups.dart';
import 'saved_date_filter.dart';
import 'session_status.dart';
import 'shared_with_me.dart';
import '/pages/usage/global_usage_source.dart';
import 'session_card_text.dart' show sessionWorktreeBranch;
import '/custom_code/actions/rpc_github.dart' show PrInfo, kPrCacheTtl;
import 'dart:async';
import 'dart:collection';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:flutter/foundation.dart';

// Re-export ErrorType from custom_functions for backward compatibility
export '/flutter_flow/custom_functions.dart' show ErrorType;

enum LoadingState { initial, loading, loaded, error }

class HomeModel extends FlutterFlowModel<HomeWidget> {
  static const int pageSize = 50;

  // Agent instances (sessions) state
  List<dynamic> agentInstances = [];
  // The user's projects in the backend's order (their drag order first, then
  // recency), archived ones included — names, icons + order for the "Project"
  // grouping, and which sessions to hide. Seeded from cache so the groups
  // paint in the right order before the refresh lands.
  List<dynamic> projects = [];

  /// Sessions other people shared with the user (`scope=shared`), for the
  /// "Shared with me" group at the end of Home (see [getSharedGroups]). Kept
  /// apart from [agentInstances] so the user's own list, its pins, paging and
  /// cache never hold someone else's work. In memory only: the group paints
  /// once the first refresh lands.
  List<dynamic> sharedInstances = [];
  LoadingState loadingState = LoadingState.initial;
  bool showFilters = false;
  String selectedTab = 'All';
  String selectedAgentType = 'All';
  String selectedDateRange = 'All Time';
  String selectedGroupBy = 'Time';

  /// The Machines view: the list split into one section per machine (see
  /// [getMachineSections]). Off by default.
  bool displayMachines = false;

  /// The user's machines, for the Machines view's names and offline marks and
  /// for each session's liveness. Shared through [SessionLiveness] so the
  /// chat page, opened on top of Home, judges its session by the same rows.
  List<dynamic> _machines = [];
  List<dynamic> get machines => _machines;
  set machines(List<dynamic> value) {
    _machines = value;
    SessionLiveness.instance.rememberMachines(value);
    GlobalUsageSource.instance.setMachines(value);
  }
  DateTimeRange? customDateRange;
  Timer? _refreshTimer;
  // Instance-list events from the shared user-scoped WebSocket. The client
  // (VicoaWsClient) owns the connection and its reconnect/backoff loop.
  StreamSubscription<Map<String, dynamic>>? _wsSubscription;
  // Lightweight new-message arrivals (not gated on chat-page watch). Advances
  // each row's `latest_message_at` so the session list's "Xm ago" stays fresh.
  StreamSubscription<Map<String, dynamic>>? _messageArrivedSubscription;
  // Machine rows from the socket, for the Machines view and for each
  // session's liveness (see `_handleWsMachineEvent`).
  StreamSubscription<Map<String, dynamic>>? _machineSubscription;
  // Re-renders Home on a clock while it is on screen. The "Xm ago" labels,
  // each session's liveness and each machine's online mark are functions of
  // elapsed time, and a session or machine that goes quiet sends nothing, so
  // without a tick none of them would move.
  Timer? _clockTimer;
  static const Duration _clockInterval = Duration(seconds: 15);
  // A refresh asked for while one is in flight runs once more after it,
  // instead of being dropped: the resync a socket reconnect asks for, or the
  // refetch a filter change needs, must not be lost to one already running.
  bool _refreshQueued = false;
  bool _queuedResetWindow = false;
  bool _disposed = false;
  // Socket rows applied while a list fetch is in flight, laid back over its
  // snapshot when it lands (see `reconcileRows`), and sessions created in
  // that window, which the snapshot may not have yet.
  final Map<String, Map<String, dynamic>> _patchedDuringFetch = {};
  final Map<String, Map<String, dynamic>> _createdDuringFetch = {};
  // `id|status` of updates for sessions the list doesn't hold that already
  // cost a refetch. A session the list never shows (closed, under an
  // active-only filter) still gets a frame every 30 s while its agent runs;
  // one refetch per id and status is enough to pick it up when it matters.
  final Set<String> _unknownRefetched = {};
  // Coalesces UI notifies during agent streaming bursts (10-50 msg/s). Without
  // this, every message triggers a full ListView rebuild — but the visible
  // "Xm ago" is minute-granular so sub-second rebuilds are pure waste. The
  // in-memory `agentInstances` patches are applied synchronously regardless;
  // only the rebuild is debounced. Cache writes ride on the next periodic
  // `instance_updated` (heartbeat-driven, ~30s) — no need to write here.
  Timer? _messageArrivedFlushTimer;
  static const Duration _messageArrivedFlushDelay = Duration(seconds: 2);

  // Realtime degradation indicator — `true` means the realtime connection has
  // been down long enough that the list is likely stale. Debounced so brief
  // blips (server hot-reload, cellular handoff) don't flash a banner.
  bool realtimeDegraded = false;
  Timer? _realtimeDegradedDebounceTimer;
  static const Duration _realtimeDegradedDebounce = Duration(seconds: 5);
  String? errorMessage;
  bool hasError = false;
  functions.ErrorType errorType = functions.ErrorType.none;
  bool isPerformingAction = false;
  bool _isRefreshing = false;
  Function? _notifyUI;
  int _previousSessionCount = 0;
  DateTime? _lastUserInteraction;
  bool isLoadingMore = false;
  bool hasMorePages = true;
  int? _nextPage = 1;
  int _highestLoadedPage = 1;
  bool _reachedPaginationEnd = false;
  final Set<String> _deletedInstanceIds = {};
  // Current branch of each main-checkout session's cwd, for the card's second
  // line (a worktree session already carries its branch). Seeded from the
  // persisted cache so cards paint on the first frame; refreshed over RPC
  // whenever the list is (re)loaded.
  late final CheckoutBranchResolver _checkoutBranches;
  // The pull request behind each git session's checkout, for the color of
  // its card's branch icon. Seeded from the persisted cache like the branches.
  late final CheckoutPullRequests _pullRequests;
  Timer? _prPollTimer;

  /// How often the PRs of a repo with a linked worktree are re-checked while
  /// Home is on screen: the backstop for what nothing announces, such as a
  /// merge on github.com or CI finishing.
  static const Duration _prPollInterval = Duration(minutes: 3);

  /// A pull-to-refresh is the user asking for fresh state, so it reuses only a
  /// PR answer this recent; repeated pulls still collapse into one request.
  static const Duration _prPullMaxAge = Duration(seconds: 10);

  // The shared list's own refresh while Home is on screen. The user-scoped
  // socket carries only the user's own sessions, so an owner archiving or
  // renaming a shared one reaches this list only through a fetch: the full
  // refresh (pull, reconnect, resume, back from a chat) and this poll, at the
  // web sidebar's idle cadence. It runs only while the user has something
  // shared, so the many with no share at all pay no extra request.
  Timer? _sharedPollTimer;
  static const Duration _sharedPollInterval = Duration(seconds: 30);
  bool _sharedRefreshing = false;

  /// A session in one of these is mid-turn; leaving them ends the turn.
  static const Set<String> _workingStatuses = {'ACTIVE', 'STALE'};

  @override
  void initState(BuildContext context) {
    debugLogWidgetClass(this);
    final prefs = FFAppState().userPreferences;
    selectedGroupBy = prefs.homeFilterGroupBy;
    displayMachines = prefs.homeDisplayMachines;
    // 'Active' was stored as 'Not closed' before the rename; carry it over.
    selectedTab =
        prefs.homeFilterStatus == 'Not closed' ? 'Active' : prefs.homeFilterStatus;
    selectedAgentType = prefs.homeFilterAgentType;
    final dateFilter = restoreDateFilter(
        prefs.homeFilterDateRange, prefs.homeFilterCustomStart, prefs.homeFilterCustomEnd);
    selectedDateRange = dateFilter.range;
    customDateRange = dateFilter.custom;
    _checkoutBranches = CheckoutBranchResolver(
      call: actions.VicoaWsClient.instance.callRpc,
      onChanged: () {
        _notifyUI?.call();
        // A main-checkout session only becomes a PR target once its branch is
        // known (see `_prProbeTargets`).
        _refreshPullRequests(onlyUnknown: true);
      },
      seed: FFAppState().cachedCheckoutBranches,
      persist: (b) => FFAppState().cachedCheckoutBranches = b,
    );
    _pullRequests = CheckoutPullRequests(
      call: actions.VicoaWsClient.instance.callRpc,
      onChanged: () => _notifyUI?.call(),
      seed: FFAppState().cachedCheckoutPullRequests,
      persist: (state) => FFAppState().cachedCheckoutPullRequests = state,
    );
    _loadCachedData();
    _startPeriodicRefresh();
    _startPrPoll();
    _startSharedPoll();
    _connectWs();
  }

  /// [instance]'s liveness, derived from its heartbeat and its machine's
  /// (see `session_liveness.dart`) rather than read from the `live_state`
  /// the server stamped on the row when it was fetched, which never decays.
  String liveStateFor(Map<dynamic, dynamic> instance) => SessionLiveness.instance.liveStateOf(instance);

  bool _onOfflineMachine(Map<dynamic, dynamic> instance) =>
      liveStateFor(instance) == actions.kLiveStateMachineOffline;

  /// Pull request of the checkout [instance] runs in, or null when it has
  /// none, it isn't known yet, or the card shows no branch to color.
  PrInfo? pullRequestFor(Map<String, dynamic> instance) {
    final branch = _displayedBranch(instance);
    if (branch == null) return null;
    final machineId = instance['machine_id']?.toString() ?? '';
    final project = instance['project']?.toString() ?? '';
    if (machineId.isEmpty || project.isEmpty) return null;
    return _pullRequests.prFor(machineId, project, branch: branch);
  }

  /// The branch the card's second line shows (see `sessionCardRow2`).
  String? _displayedBranch(Map<String, dynamic> instance) {
    final branch = sessionWorktreeBranch(instance) ?? checkoutBranchFor(instance);
    return branch == null || branch.isEmpty ? null : branch;
  }

  /// The distinct folders behind the git sessions on screen: those whose card
  /// shows a branch, on a machine the list doesn't report offline.
  List<PrProbeTarget> _prProbeTargets() {
    final seen = <String>{};
    final targets = <PrProbeTarget>[];
    for (final group in getGroupedSessions()) {
      for (final s in group.sessions) {
        if (s is! Map<String, dynamic>) continue;
        if (_onOfflineMachine(s)) continue;
        if (_displayedBranch(s) == null) continue;
        final machineId = s['machine_id']?.toString() ?? '';
        final project = s['project']?.toString() ?? '';
        if (machineId.isEmpty || project.isEmpty) continue;
        if (seen.add('$machineId|$project')) {
          targets.add((machineId: machineId, path: project));
        }
      }
    }
    return targets;
  }

  void _refreshPullRequests({bool onlyUnknown = false, Duration maxAge = kPrCacheTtl}) {
    unawaited(_pullRequests.refresh(_prProbeTargets(), onlyUnknown: onlyUnknown, maxAge: maxAge));
  }

  void _startPrPoll() {
    _prPollTimer = Timer.periodic(_prPollInterval, (_) {
      if (!isRouteVisible) return;
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) return;
      unawaited(_pullRequests.poll(_prProbeTargets()));
    });
  }

  /// A session stopped working: its agent may just have opened or merged a
  /// PR, or switched a branch, while the user watched, so no other trigger
  /// comes. Re-read that session's checkout only; no other repo changed.
  void _onTurnEnded(Map<String, dynamic> instance) {
    if (_onOfflineMachine(instance)) return;
    final machineId = instance['machine_id']?.toString() ?? '';
    final project = instance['project']?.toString() ?? '';
    if (machineId.isEmpty || project.isEmpty) return;
    final target = (machineId: machineId, path: project);
    if (sessionWorktreeBranch(instance) == null) {
      unawaited(_checkoutBranches.refresh([target]));
    }
    if (_displayedBranch(instance) != null) _pullRequests.requestTurnRefresh(target);
  }

  /// Live branch of the checkout [instance] runs in (`''` for a detached
  /// HEAD), or `null` while unknown / not a repo.
  String? checkoutBranchFor(Map<String, dynamic> instance) {
    final machineId = instance['machine_id']?.toString() ?? '';
    final project = instance['project']?.toString() ?? '';
    if (machineId.isEmpty || project.isEmpty) return null;
    return _checkoutBranches.branchFor(machineId, project);
  }

  /// The distinct checkouts behind the sessions currently on screen. Worktree
  /// sessions are skipped (their branch is in the payload), as are machines
  /// the list already reports offline — the relay would just answer
  /// `no_handler`.
  List<BranchProbeTarget> _branchProbeTargets() {
    final seen = <String>{};
    final targets = <BranchProbeTarget>[];
    for (final group in getGroupedSessions()) {
      for (final s in group.sessions) {
        if (s is! Map<String, dynamic>) continue;
        if (sessionWorktreeBranch(s) != null) continue;
        if (_onOfflineMachine(s)) continue;
        final machineId = s['machine_id']?.toString() ?? '';
        final project = s['project']?.toString() ?? '';
        if (machineId.isEmpty || project.isEmpty) continue;
        if (seen.add(branchCacheKey(machineId, project))) {
          targets.add((machineId: machineId, path: project));
        }
      }
    }
    return targets;
  }

  /// Re-read the branch labels and the PRs behind them. [prMaxAge] is how old
  /// a reused PR answer may be.
  void _refreshCheckoutBranches({bool onlyUnknown = false, Duration prMaxAge = kPrCacheTtl}) {
    unawaited(_checkoutBranches.refresh(_branchProbeTargets(), onlyUnknown: onlyUnknown));
    _refreshPullRequests(onlyUnknown: onlyUnknown, maxAge: prMaxAge);
  }

  // Set UI notification callback
  void setNotifyUI(Function callback) {
    _notifyUI = callback;
  }

  // Centralized loading state management
  void _setLoadingState(LoadingState state) {
    loadingState = state;
    debugPrint('HomeModel: Loading state changed to $state');
  }

  // Load cached data immediately for instant display
  void _loadCachedData() {
    final appState = FFAppState();
    projects = appState.cachedProjects;
    machines = appState.cachedMachines;
    // The cached rows are only as current as when they were written; judge
    // their liveness at that moment until the refetch lands.
    SessionLiveness.instance.seedFromCache(appState.cachedAgentInstancesTimestamp);

    // Load cached data if available
    if (appState.cachedAgentInstances.isNotEmpty) {
      agentInstances = appState.cachedAgentInstances;
      _previousSessionCount = agentInstances.length;
      _highestLoadedPage =
          agentInstances.isEmpty ? 1 : ((agentInstances.length - 1) ~/ pageSize) + 1;
      _nextPage = _highestLoadedPage + 1;
      hasMorePages = true;
      _reachedPaginationEnd = false;
      _setLoadingState(LoadingState.loaded);
    } else {
      // Keep loading state as initial if no cache
      _setLoadingState(LoadingState.initial);
    }
  }

  bool get _isRealtimeConnected => actions.VicoaWsClient.instance.isConnected;

  // Fallback periodic refresh — only polls when the realtime stream is down
  void _startPeriodicRefresh() {
    _refreshTimer = Timer.periodic(Duration(seconds: 60), (timer) {
      if (_isRefreshing || _isRealtimeConnected) return;
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) return;
      _fetchAllData(showLoading: false, notifyUI: true);
    });
  }

  // Attach to the shared user-scoped WebSocket for real-time instance updates.
  // The client owns the connection and reconnect loop; this model just listens.
  void _connectWs() {
    final client = actions.VicoaWsClient.instance;
    client.retain();
    _wsSubscription = client.instanceEvents.listen(_handleWsInstanceEvent);
    _messageArrivedSubscription =
        client.messageArrivedEvents.listen(_handleMessageArrived);
    _machineSubscription = client.machineEvents.listen(_handleWsMachineEvent);
    _clockTimer = Timer.periodic(_clockInterval, (_) {
      if (!isRouteVisible) return;
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) return;
      _notifyUI?.call();
    });
  }

  // Keep the machines' heartbeats current from the socket, for the Machines
  // view and for telling a session on a machine that went offline. A list
  // fetched once read every machine as offline 90 s later, until the next
  // full refresh. The server sends each connected daemon's row every 30 s; a
  // reconnect refetches what was missed (the list resync fetches machines
  // too), and so does a machine the list lacks (registered since the fetch),
  // so it lands in the server's order. Only the Machines view shows a
  // machine's own beat; the sessions' liveness follows on the clock.
  void _handleWsMachineEvent(Map<String, dynamic> event) {
    if (event['event'] != 'machine_updated') return;
    final merged = machine_utils.mergeMachineInPlace(machines, event['data']);
    if (merged == null) {
      unawaited(refreshMachines());
      return;
    }
    machines = merged;
    if (displayMachines) _notifyUI?.call();
  }

  // Advance the matching instance's `latest_message_at` (and preview) when a
  // new message lands. The WS `instance-update` frame body doesn't carry
  // message metadata, so without this the row's relative time goes stale
  // until the next REST refresh (60s poll or pull-to-refresh).
  void _handleMessageArrived(Map<String, dynamic> event) {
    final data = event['data'];
    if (data is! Map) return;
    final instanceId = event['instance_id']?.toString() ??
        data['instance_id']?.toString();
    if (instanceId == null) return;
    final createdAt = data['created_at']?.toString();
    if (createdAt == null || createdAt.isEmpty) return;
    if (_deletedInstanceIds.contains(instanceId)) return;

    final idx =
        agentInstances.indexWhere((i) => i is Map && i['id'] == instanceId);
    if (idx == -1) return;

    final existing = Map<String, dynamic>.from(agentInstances[idx] as Map);
    // Don't go backwards if a stale arrival lands after a newer one.
    if (!isLaterTimestamp(createdAt, existing['latest_message_at'])) return;

    existing['latest_message_at'] = createdAt;
    existing['latest_message'] = data['content'];
    agentInstances = List.from(agentInstances)..[idx] = existing;
    // Coalesce notifies during streaming bursts. Cache is not written here —
    // the next `instance_updated` (heartbeat-driven, ~30s) writes the full
    // list including these patched fields.
    _messageArrivedFlushTimer?.cancel();
    _messageArrivedFlushTimer = Timer(_messageArrivedFlushDelay, () {
      _messageArrivedFlushTimer = null;
      _notifyUI?.call();
    });
  }

  // Schedule the "Reconnecting…" banner — only flips visible after the debounce
  // so transient blips don't flash a banner on screen.
  void _onWsDisconnected() {
    if (realtimeDegraded || _realtimeDegradedDebounceTimer != null) return;
    _realtimeDegradedDebounceTimer = Timer(_realtimeDegradedDebounce, () {
      _realtimeDegradedDebounceTimer = null;
      // Skip if we reconnected during the debounce window.
      if (_isRealtimeConnected) return;
      realtimeDegraded = true;
      _notifyUI?.call();
    });
  }

  // Clear the banner the moment we re-establish — no debounce on the way down.
  void _clearRealtimeDegraded() {
    _realtimeDegradedDebounceTimer?.cancel();
    _realtimeDegradedDebounceTimer = null;
    if (!realtimeDegraded) return;
    realtimeDegraded = false;
    _notifyUI?.call();
  }

  // Force a data refresh — used by the lifecycle hook when the app returns to
  // the foreground. VicoaWsClient reconnects the socket on resume itself; this
  // just resyncs the list in case updates were missed while backgrounded.
  void forceWsReconnect() {
    if (!_isRefreshing) {
      unawaited(_fetchAllData(showLoading: false, notifyUI: true));
    }
  }

  void _handleWsInstanceEvent(Map<String, dynamic> event) {
    final eventType = event['event'] as String?;
    final data = event['data'];

    // On (re)connect, resync the list — a fire-and-forget broadcast missed
    // during the disconnect window would otherwise only surface on the next
    // 60 s poll or a manual refresh.
    if (eventType == 'connected') {
      _clearRealtimeDegraded();
      _fetchAllData(showLoading: false, notifyUI: true);
      return;
    }

    if (eventType == 'disconnected') {
      _onWsDisconnected();
      return;
    }

    if (eventType == 'heartbeat' || data == null || data is! Map) return;

    final id = data['id']?.toString();
    if (id == null) return;

    if (eventType == 'instance_created') {
      if (_deletedInstanceIds.contains(id)) return;
      final existing = agentInstances.any((i) => i is Map && i['id'] == id);
      if (!existing) {
        if (_isRefreshing) _createdDuringFetch[id] = Map<String, dynamic>.from(data);
        agentInstances = [data, ...agentInstances];
        _previousSessionCount = agentInstances.length;
        FFAppState().cachedAgentInstances = agentInstances;
        FFAppState().cachedAgentInstancesTimestamp = DateTime.now();
        _notifyUI?.call();
        // Label a checkout we have never seen without re-asking every known
        // one, so a burst of spawns doesn't fan out.
        _refreshCheckoutBranches(onlyUnknown: true);
      }
    } else if (eventType == 'instance_updated') {
      if (_deletedInstanceIds.contains(id)) return;
      final patch = <String, dynamic>{
        for (final e in data.entries) e.key.toString(): e.value,
      };
      if (_isRefreshing) {
        (_patchedDuringFetch[id] ??= <String, dynamic>{}).addAll(patch);
      }
      final idx = agentInstances.indexWhere((i) => i is Map && i['id'] == id);
      if (idx != -1) {
        final updated = Map<String, dynamic>.from(agentInstances[idx] as Map);
        final before = updated['status']?.toString();
        updated.addAll(patch);
        agentInstances = List.from(agentInstances)..[idx] = updated;
        FFAppState().cachedAgentInstances = agentInstances;
        FFAppState().cachedAgentInstancesTimestamp = DateTime.now();
        _notifyUI?.call();
        final after = updated['status']?.toString();
        if (_workingStatuses.contains(before) && !_workingStatuses.contains(after)) {
          _onTurnEnded(updated);
        }
      } else if (_unknownRefetched.add('$id|${patch['status']}')) {
        // Unknown instance: refetch to pick it up, once per id and status. A
        // session this list never holds (a closed one under an active-only
        // filter, one past the loaded pages) keeps sending a frame every 30 s
        // while its agent runs, and each used to cost a full list fetch.
        _fetchAllData(showLoading: false, notifyUI: true);
      }
    }
  }

  // Which status tabs show only non-closed sessions — for those we let the
  // backend paginate the active set directly (active_only=true), matching the
  // web sidebar. "All" and "Closed" need closed rows in the page, so they page
  // over the full set. Without this, closed sessions (usually the majority)
  // fill every page and the client status filter empties them, so scrolling an
  // "Active" view surfaces almost nothing.
  bool get _fetchActiveOnly => selectedTab != 'All' && selectedTab != 'Closed';

  // Rewind the pagination cursor to the first page. Used when the backend
  // result set changes under us (the active_only ⇄ full switch on a tab change).
  void _resetPagination() {
    _nextPage = 1;
    _highestLoadedPage = 1;
    hasMorePages = true;
    _reachedPaginationEnd = false;
  }

  // Core data fetching logic - single source of truth
  Future<void> _fetchAllData({
    required bool showLoading,
    bool notifyUI = false,
    bool resetWindow = false,
  }) async {
    if (_isRefreshing) {
      _refreshQueued = true;
      _queuedResetWindow = _queuedResetWindow || resetWindow;
      return;
    }

    _isRefreshing = true;
    _patchedDuringFetch.clear();
    _createdDuringFetch.clear();
    final appState = FFAppState();

    if (showLoading) {
      // Only flip to the centered-spinner state when we have nothing to show.
      // If cached data is already on screen, the RefreshIndicator's pull
      // spinner is the right affordance — blanking the list to a spinner is
      // jarring and hides what the user was reading.
      if (agentInstances.isEmpty) {
        _setLoadingState(LoadingState.loading);
      }
      hasError = false;
      errorMessage = null;
      errorType = functions.ErrorType.none;
    }

    try {
      final now = DateTime.now();
      final previousHasMorePages = hasMorePages;
      final previousNextPage = _nextPage;
      // Refresh the full loaded range so status changes / new instances on
      // pages 2+ become visible too. Backend caps `limit` at 100 (5 pages).
      // If the user has paginated past that, we still refresh the first 100
      // and preserve the rest of the local tail.
      final pagesToRefresh = _highestLoadedPage < 1 ? 1 : _highestLoadedPage;
      final refreshFetchSize = (pagesToRefresh * pageSize).clamp(pageSize, 100);
      // Alongside the sessions, not after: the project grouping needs both.
      final projectsFuture = actions.apiGetProjects(includeArchived: true);
      // Null on failure, which keeps the shared list on screen.
      final sharedFuture = actions.apiGetSharedAgentInstances();
      // The Machines view names its sections and marks the offline ones, and
      // every view tells a session on an offline machine by its heartbeat.
      final machinesFuture = refreshMachines();
      final response = await actions.apiGetAllAgentInstances(
        page: 1,
        pageSize: refreshFetchSize,
        activeOnly: _fetchActiveOnly,
      );
      final refreshedProjects = await projectsFuture;
      if (refreshedProjects != null && refreshedProjects.isNotEmpty) {
        projects = refreshedProjects;
        appState.cachedProjects = refreshedProjects;
      }
      final refreshedShared = await sharedFuture;
      if (refreshedShared != null) sharedInstances = refreshedShared;
      await machinesFuture;
      // The rows were read before this response landed; what the socket
      // delivered meanwhile is newer and won't be sent again.
      final newInstances = reconcileRows(
        (response['items'] as List?) ?? <dynamic>[],
        agentInstances,
        patches: _patchedDuringFetch,
      );
      final pagesFetched = (newInstances.length / pageSize).ceil();
      // For a true full-range refresh, treat the fetched window as authoritative
      // (drops any locally-cached items that were deleted on the server within
      // that range). Only preserve a tail when the user has scrolled past the
      // backend's 100-item cap. A resetWindow refetch (the fetch-set changed on
      // a tab switch) is always authoritative — never carry the old tail over.
      final preserveTail =
          !showLoading && !resetWindow && agentInstances.length > newInstances.length;
      final mergedInstances =
          mergeRefreshedInstances(newInstances, preserveExistingTail: preserveTail);
      // A session announced while the fetch ran may be missing from its rows.
      for (final created in _createdDuringFetch.entries) {
        if (_deletedInstanceIds.contains(created.key)) continue;
        if (mergedInstances.any((i) => i is Map && i['id']?.toString() == created.key)) continue;
        mergedInstances.insert(0, created.value);
      }
      final responseHasMore = response['hasMore'] == true;
      final responseNextPage = response['nextPage'] as int?;

      // Update local state
      agentInstances = mergedInstances;
      _highestLoadedPage =
          pagesFetched > _highestLoadedPage ? pagesFetched : _highestLoadedPage;
      if (showLoading || !preserveTail) {
        hasMorePages = responseHasMore;
        _reachedPaginationEnd = !responseHasMore;
        _nextPage = responseNextPage ??
            (responseHasMore ? _highestLoadedPage + 1 : null);
      } else if (_reachedPaginationEnd) {
        hasMorePages = false;
        _nextPage = null;
      } else {
        final minimumNextPage = _highestLoadedPage + 1;
        hasMorePages = previousHasMorePages || responseHasMore;
        final candidateNextPage = responseNextPage ?? previousNextPage ?? minimumNextPage;
        _nextPage = hasMorePages
            ? (candidateNextPage < minimumNextPage ? minimumNextPage : candidateNextPage)
            : null;
      }

      // Update cache
      appState.cachedAgentInstances = mergedInstances;
      appState.cachedAgentInstancesTimestamp = now;
      SessionLiveness.instance.listSynced();

      // Track session count changes
      final hasNewSessions = mergedInstances.length > _previousSessionCount;
      _previousSessionCount = mergedInstances.length;

      if (hasNewSessions) {
        debugPrint('New sessions detected! Total: ${mergedInstances.length}');
      }

      hasError = false;
      errorType = functions.ErrorType.none;
      if (showLoading) {
        _setLoadingState(LoadingState.loaded);
      }

      // Notify UI if requested
      if (notifyUI && _notifyUI != null) {
        _notifyUI!();
      }
      // A pull-to-refresh (or a first load) wants fresh PR state.
      _refreshCheckoutBranches(prMaxAge: showLoading ? _prPullMaxAge : kPrCacheTtl);
    } on actions.AuthenticationException catch (e) {
      debugPrint('Authentication error: $e');
      if (showLoading) {
        _handleAuthError(appState);
      }
    } on actions.ServiceUnavailableException catch (e) {
      debugPrint('Service unavailable: $e');
      if (showLoading) {
        _handleServiceUnavailableError(appState);
      }
    } on actions.NetworkException catch (e) {
      debugPrint('Network error: $e');
      if (showLoading) {
        _handleNetworkError(appState);
      }
    } catch (e) {
      debugPrint('Unexpected error: $e');
      if (showLoading) {
        _handleServerError(appState);
      }
    } finally {
      _isRefreshing = false;
      _patchedDuringFetch.clear();
      _createdDuringFetch.clear();
      if (_refreshQueued && !_disposed) {
        final resetWindow = _queuedResetWindow;
        _refreshQueued = false;
        _queuedResetWindow = false;
        unawaited(_fetchAllData(showLoading: false, notifyUI: true, resetWindow: resetWindow));
      }
    }
  }

  @visibleForTesting
  List<dynamic> mergeRefreshedInstances(
    List<dynamic> firstPageInstances, {
    required bool preserveExistingTail,
  }) {
    if (!preserveExistingTail || agentInstances.isEmpty) {
      return firstPageInstances.where((instance) {
        if (instance is! Map) return true;
        final instanceId = instance['id']?.toString();
        return instanceId == null || !_deletedInstanceIds.contains(instanceId);
      }).toList();
    }

    final firstPageIds = firstPageInstances
        .whereType<Map>()
        .map((instance) => instance['id']?.toString())
        .whereType<String>()
        .toSet();

    final remainingInstances = agentInstances.where((instance) {
      if (instance is! Map) {
        return true;
      }
      final instanceId = instance['id']?.toString();
      return instanceId == null || !firstPageIds.contains(instanceId);
    }).toList();

    final filteredFirstPage = firstPageInstances.where((instance) {
      if (instance is! Map) return true;
      final instanceId = instance['id']?.toString();
      return instanceId == null || !_deletedInstanceIds.contains(instanceId);
    }).toList();

    final filteredRemaining = remainingInstances.where((instance) {
      if (instance is! Map) return true;
      final instanceId = instance['id']?.toString();
      return instanceId == null || !_deletedInstanceIds.contains(instanceId);
    }).toList();

    return [...filteredFirstPage, ...filteredRemaining];
  }

  Future<void> loadMoreAgents() async {
    final pageToLoad = _nextPage;
    if (pageToLoad == null || !hasMorePages || isLoadingMore || _isRefreshing) {
      return;
    }

    isLoadingMore = true;
    _notifyUI?.call();

    try {
      final response = await actions.apiGetAllAgentInstances(
        page: pageToLoad,
        pageSize: pageSize,
        activeOnly: _fetchActiveOnly,
      );
      final nextItems = (response['items'] as List?) ?? <dynamic>[];
      final existingIds = agentInstances
          .whereType<Map>()
          .map((instance) => instance['id']?.toString())
          .whereType<String>()
          .toSet();

      final uniqueNextItems = nextItems.where((instance) {
        if (instance is! Map) {
          return true;
        }
        final instanceId = instance['id']?.toString();
        return instanceId == null ||
            (!existingIds.contains(instanceId) &&
                !_deletedInstanceIds.contains(instanceId));
      }).toList();

      if (uniqueNextItems.isNotEmpty) {
        agentInstances = [...agentInstances, ...uniqueNextItems];
        final appState = FFAppState();
        appState.cachedAgentInstances = agentInstances;
        appState.cachedAgentInstancesTimestamp = DateTime.now();
        _previousSessionCount = agentInstances.length;
        _highestLoadedPage = pageToLoad;
        // A deeper page can surface a checkout the first page didn't have.
        _refreshCheckoutBranches(onlyUnknown: true);
      }

      // End pagination only on the backend's word — an empty page or
      // hasMore=false. A page whose rows were all already loaded (dedup emptied
      // `uniqueNextItems`, e.g. a WS-prepended head shifted the offsets) is NOT
      // the end: advance so the scroll doesn't wedge with more sessions still
      // unfetched. An offset past the end returns an empty page, which stops us.
      final rawCount = nextItems.length;
      final responseHasMore = response['hasMore'] == true;
      if (rawCount == 0 || !responseHasMore) {
        hasMorePages = false;
        _nextPage = null;
        _reachedPaginationEnd = true;
      } else {
        hasMorePages = true;
        _nextPage = (response['nextPage'] as int?) ?? (pageToLoad + 1);
        _reachedPaginationEnd = false;
      }
    } catch (e) {
      debugPrint('Error loading more agent instances: $e');
    } finally {
      isLoadingMore = false;
      _notifyUI?.call();
    }
  }

  // Handle authentication errors (only when refresh fails)
  void _handleAuthError(FFAppState appState) {
    hasError = true;
    errorType = functions.ErrorType.authentication;
    final l = tr();
    if (loggedIn) {
      errorMessage = l.homeErrorConnecting;
    } else {
      errorMessage = l.homeErrorSessionExpired;
    }

    if (appState.cachedAgentInstances.isNotEmpty) {
      // Show cached data with error indicator
      agentInstances = appState.cachedAgentInstances;
      _setLoadingState(LoadingState.loaded);
      debugPrint('Using cached data due to auth error');
    } else {
      // No cache - show empty state with error
      agentInstances = [];
      _setLoadingState(LoadingState.error);
    }
  }

  // Handle network errors
  void _handleNetworkError(FFAppState appState) {
    final l = tr();
    hasError = true;
    errorType = functions.ErrorType.network;
    errorMessage = l.homeErrorOfflineCached;

    if (appState.cachedAgentInstances.isNotEmpty) {
      // Show cached data with warning
      agentInstances = appState.cachedAgentInstances;
      _setLoadingState(LoadingState.loaded);
      debugPrint('Using cached data due to network error');
    } else {
      // No cache - show empty state
      agentInstances = [];
      errorMessage = l.homeErrorOffline;
      _setLoadingState(LoadingState.error);
    }
  }

  void _handleServiceUnavailableError(FFAppState appState) {
    final l = tr();
    hasError = true;
    errorType = functions.ErrorType.server;
    errorMessage = l.homeErrorServiceUnavailable;

    if (appState.cachedAgentInstances.isNotEmpty) {
      agentInstances = appState.cachedAgentInstances;
      _setLoadingState(LoadingState.loaded);
      debugPrint('Using cached data due to service unavailable');
    } else {
      agentInstances = [];
      errorMessage = l.homeErrorServiceUnavailableRetry;
      _setLoadingState(LoadingState.error);
    }
  }

  // Handle server/general errors
  void _handleServerError(FFAppState appState) {
    hasError = true;
    errorType = functions.ErrorType.server;
    errorMessage = tr().homeErrorLoadSessionsFailed;

    if (appState.cachedAgentInstances.isNotEmpty) {
      // Silently use cache for server errors
      agentInstances = appState.cachedAgentInstances;
      hasError = false; // Don't show error for server issues if cache exists
      _setLoadingState(LoadingState.loaded);
    } else {
      // No cache - show error
      agentInstances = [];
      _setLoadingState(LoadingState.error);
    }
  }

  // Main entry point for loading data
  Future<void> loadAgents({bool forceRefresh = false}) async {
    final appState = FFAppState();

    if (forceRefresh) {
      // User-initiated refresh (pull-to-refresh)
      _lastUserInteraction = DateTime.now();

      // Wait for ongoing refresh to complete
      int waitCount = 0;
      while (_isRefreshing && waitCount < 50) {
        await Future.delayed(Duration(milliseconds: 100));
        waitCount++;
      }

      await _fetchAllData(showLoading: true);
      return;
    }

    // Smart caching for non-force refresh
    final hasValidCache = _isCacheValid() && appState.cachedAgentInstances.isNotEmpty;

    if (hasValidCache) {
      _loadFromCache(appState);
      unawaited(_fetchAllData(showLoading: false, notifyUI: true));
    } else {
      await _fetchAllData(showLoading: true);
    }
  }

  // Load data from cache. The chat page writes its optimistic changes
  // (status, resume) there, so a cache that differs from the list is taken —
  // but message arrivals are only patched into the list (not written to the
  // cache), so each row keeps its newer latest message and heartbeat rather
  // than jumping back in time until the refetch lands.
  void _loadFromCache(FFAppState appState) {
    final cached = appState.cachedAgentInstances;
    if (agentInstances.isEmpty) {
      agentInstances = cached;
      _setLoadingState(LoadingState.loaded);
    } else if (!identical(agentInstances, cached)) {
      agentInstances = reconcileRows(cached, agentInstances);
      _setLoadingState(LoadingState.loaded);
    }
  }

  // Check if cache is still valid (less than 1 minute old)
  bool _isCacheValid() {
    final appState = FFAppState();
    if (appState.cachedAgentInstancesTimestamp == null) {
      return false;
    }

    final cacheAge = DateTime.now().difference(appState.cachedAgentInstancesTimestamp!);
    return cacheAge.inMinutes < 1;
  }

  List<dynamic> getFilteredSessions() => agentInstances.where(sessionFilter()).toList();

  /// Home's Status, Agent and Date filters as one test of a session, for the
  /// user's own list and the "Shared with me" group alike. The date window is
  /// fixed when the test is made.
  bool Function(dynamic instance) sessionFilter() {
    bool statusMatches(dynamic instance) {
      // Same sets as the web sidebar (session_status.dart). The extra names on
      // each branch are values older builds persisted.
      final status = instance['status'] as String?;
      switch (selectedTab) {
        case 'In progress':
        case 'Running':
          return isInProgressStatus(status);
        case 'In review':
        case 'Need Input':
        case 'Waiting':
          return status == 'AWAITING_INPUT';
        case 'Done':
        case 'Tasks Done':
        case 'Completed':
          return status == 'REVIEWED';
        case 'Active':
        case 'Not closed':
          return !isClosedStatus(status);
        case 'Closed':
          return isClosedStatus(status);
        default:
          return true;
      }
    }

    bool agentMatches(dynamic instance) {
      if (selectedAgentType == 'All') return true;
      final agentTypeName = instance['agent_type_name']?.toString().toLowerCase() ?? '';
      return agentTypeName == selectedAgentType.toLowerCase();
    }

    final now = DateTime.now();
    final todayStart = DateTime(now.year, now.month, now.day);
    final tomorrowStart = todayStart.add(Duration(days: 1));
    final sevenDaysAgo = now.subtract(Duration(days: 7));

    bool dateMatches(dynamic instance) {
      if (selectedDateRange == 'All Time') return true;
      final sessionDateRaw = instance['latest_message_at'] ?? instance['started_at'];
      if (sessionDateRaw == null) {
        return false;
      }
      final sessionDate = DateTime.tryParse(sessionDateRaw.toString());
      if (sessionDate == null) {
        return false;
      }
      final localSessionDate = sessionDate.toLocal();

      switch (selectedDateRange) {
        case 'Today':
          return !localSessionDate.isBefore(todayStart) &&
              localSessionDate.isBefore(tomorrowStart);
        case 'Last 7 Days':
          return !localSessionDate.isBefore(sevenDaysAgo);
        case 'Custom':
          if (customDateRange == null) {
            return true;
          }
          final startDate = DateTime(customDateRange!.start.year,
              customDateRange!.start.month, customDateRange!.start.day);
          final endExclusive = DateTime(customDateRange!.end.year,
                  customDateRange!.end.month, customDateRange!.end.day)
              .add(Duration(days: 1));
          return !localSessionDate.isBefore(startDate) &&
              localSessionDate.isBefore(endExclusive);
        default:
          return true;
      }
    }

    return (instance) => statusMatches(instance) && agentMatches(instance) && dateMatches(instance);
  }

  /// Whether the Project grouping lists a project with no session: Home shows
  /// the list then rather than an empty state, so the row can start one.
  bool get hasEmptyProjectGroups {
    if (selectedGroupBy != 'Project') return false;
    final groups = machinesViewOn ? getMachineSections().sections.expand((s) => s.groups) : getGroupedSessions();
    return groups.any((g) => g.isEmptyProject);
  }

  /// The Machines view follows its toggle alone, whatever the loaded sessions
  /// are: tied to them, the list would regroup on its own as a session was
  /// archived, a page loaded or a filter changed.
  bool get machinesViewOn => displayMachines;

  void setDisplayMachines(bool on) {
    displayMachines = on;
    FFAppState().updateUserPreferences((p) => p..homeDisplayMachines = on);
    if (on) unawaited(refreshMachines());
  }

  /// Fetch the machine list for the Machines view. Best effort: a failure
  /// keeps the cached list.
  Future<void> refreshMachines() async {
    try {
      final fresh = await actions.apiGetMachines();
      if (fresh.isEmpty) return;
      machines = fresh;
      FFAppState().cachedMachines = fresh;
      _notifyUI?.call();
    } catch (e) {
      debugPrint('HomeModel: machines refresh failed: $e');
    }
  }

  /// The list in the Machines view: Pinned on top as in every grouping, then
  /// each machine's sessions under its name, grouped the way the list is, the
  /// machines in the order `GET /machines` lists them (the owner's drag order
  /// first).
  ({SessionGroup? pinned, List<HomeMachineSection> sections}) getMachineSections() {
    final split = _splitPinned();
    final byId = <String, dynamic>{
      for (final m in machines)
        if (machine_utils.machineId(m) case final String id) id: m,
    };
    // Judged at the same moment as the sessions, so a machine read from cache
    // isn't marked offline before the refetch lands.
    final asOf = SessionLiveness.instance.asOf;
    bool online(String id) => byId[id] is Map && isHeartbeatFresh((byId[id] as Map)['last_heartbeat_at'], now: asOf);
    final listed = [
      for (final section in sessionsByMachine(split.unpinned, byId.keys.toList(), projects: selectedGroupBy == 'Project' ? projects : const []))
        (section, _groupSessions(section.sessions, loaded: section.machineId == null ? null : _loadedStillInFetch, machineId: section.machineId)),
    ].where((entry) => entry.$2.isNotEmpty);
    return (
      pinned: split.pinned.isEmpty
          ? null
          : SessionGroup(key: kPinnedGroupKey, label: 'Pinned', sessions: split.pinned),
      sections: [
        for (final (section, groups) in listed)
          HomeMachineSection(
            key: 'machine:${section.machineId ?? ''}',
            machineId: section.machineId,
            label: section.machineId != null && byId[section.machineId] != null
                ? machine_utils.machineDisplayName(byId[section.machineId])
                : tr().homeUnknownMachine,
            offline: section.machineId != null && byId.containsKey(section.machineId) && !online(section.machineId!),
            groups: groups,
          ),
      ],
    );
  }

  /// Whether a machine's sessions are folded under its header; remembered
  /// across launches like the Project and Status folds.
  bool isMachineCollapsed(HomeMachineSection section) =>
      FFAppState().userPreferences.homeCollapsedGroups.contains(section.key);

  void toggleMachineCollapsed(HomeMachineSection section) {
    final collapse = !isMachineCollapsed(section);
    FFAppState().updateUserPreferences((p) =>
        p..homeCollapsedGroups = withCollapsedGroup(p.homeCollapsedGroups, section.key, collapse));
  }

  List<SessionGroup> getGroupedSessions() {
    final split = _splitPinned();
    return [
      if (split.pinned.isNotEmpty)
        SessionGroup(key: kPinnedGroupKey, label: 'Pinned', sessions: split.pinned),
      ..._groupSessions(split.unpinned, loaded: _loadedStillInFetch),
    ];
  }

  List<dynamic> get _loadedStillInFetch => _fetchActiveOnly
      ? agentInstances.where((s) => s is Map && !isClosedStatus(s['status'] as String?)).toList()
      : agentInstances;

  /// The pinned sessions, and the filtered rest without them, newest first.
  ({List<dynamic> pinned, List<dynamic> unpinned}) _splitPinned() {
    // Pinned bypasses the status tab + agent filters: pulled from the raw
    // instance list, deduped out of the regular grouped stream.
    final pinned = agentInstances
        .where((s) => s['pinned_at'] != null)
        .toList()
      ..sort(_compareLatest);
    final pinnedIds = pinned.map((s) => s['id']).toSet();

    // Sessions of an archived project leave the list in every grouping, as
    // on the web sidebar; pinned ones stay, like they skip the filters.
    final unpinned = withoutArchivedProjects(getFilteredSessions(), projects)
        .where((s) => !pinnedIds.contains(s['id']))
        .toList()
      ..sort(_compareLatest);
    return (pinned: pinned, unpinned: unpinned);
  }

  /// Newest activity first.
  static int _compareLatest(dynamic a, dynamic b) {
    final aDate = DateTime.tryParse(a['latest_message_at'] ?? a['started_at'] ?? '') ?? DateTime.now();
    final bDate = DateTime.tryParse(b['latest_message_at'] ?? b['started_at'] ?? '') ?? DateTime.now();
    return bDate.compareTo(aDate);
  }

  /// The "Shared with me" group at the end of Home, in every grouping and in
  /// the Machines view (a shared row carries no machine: the server strips
  /// it). Its sessions go through Home's filters; a shared project keeps its
  /// header when none of its sessions pass, as on web.
  List<SharedGroup> getSharedGroups() {
    final newestFirst = [...sharedInstances]..sort(_compareLatest);
    return filterSharedGroups(groupSharedWithMe(newestFirst, projects), sessionFilter());
  }

  /// Whether "Shared with me" has anything to show: Home then lists it rather
  /// than an empty or first-run state.
  bool get hasSharedGroups => getSharedGroups().isNotEmpty;

  /// Whether the user has anything shared with them at all, filters aside.
  bool get _hasShares =>
      sharedInstances.isNotEmpty || projects.any((p) => p is Map && isSharedProject(p));

  void _startSharedPoll() {
    _sharedPollTimer = Timer.periodic(_sharedPollInterval, (_) {
      if (_disposed || _isRefreshing || !_hasShares || !isRouteVisible) return;
      if (WidgetsBinding.instance.lifecycleState != AppLifecycleState.resumed) return;
      unawaited(refreshShared());
    });
  }

  /// Refetch the shared list alone. Best effort: a failure keeps it.
  @visibleForTesting
  Future<void> refreshShared() async {
    if (_sharedRefreshing) return;
    _sharedRefreshing = true;
    try {
      final fresh = await actions.apiGetSharedAgentInstances();
      if (fresh == null || _disposed) return;
      sharedInstances = fresh;
      _notifyUI?.call();
    } finally {
      _sharedRefreshing = false;
    }
  }

  /// The fold of the "Shared with me" section ([groupKey] null) or of one
  /// group in it, remembered across launches like the machine folds.
  static String _sharedFoldKey(String? groupKey) =>
      groupKey == null ? 'shared' : 'shared:$groupKey';

  bool isSharedCollapsed([String? groupKey]) =>
      FFAppState().userPreferences.homeCollapsedGroups.contains(_sharedFoldKey(groupKey));

  void toggleSharedCollapsed([String? groupKey]) {
    final key = _sharedFoldKey(groupKey);
    final collapse = !isSharedCollapsed(groupKey);
    FFAppState().updateUserPreferences((p) =>
        p..homeCollapsedGroups = withCollapsedGroup(p.homeCollapsedGroups, key, collapse));
  }

  /// [sessions] grouped by [selectedGroupBy]. With [loaded], the Project
  /// grouping also lists the projects none of them is in (see
  /// [groupSessionsByProject]).
  List<SessionGroup> _groupSessions(List<dynamic> sessions, {List<dynamic>? loaded, String? machineId}) {
    List<SessionGroup> byLabel(Map<String, List<dynamic>> grouped) => [
          for (final e in grouped.entries)
            SessionGroup(key: e.key, label: e.key, sessions: e.value),
        ];
    if (selectedGroupBy == 'Project') {
      return groupSessionsByProject(sessions, projects, loaded: loaded, machineId: machineId);
    } else if (selectedGroupBy == 'Status') {
      return byLabel(_groupByStatus(sessions));
    }
    return byLabel(_groupByTime(sessions));
  }

  Map<String, List<dynamic>> _groupByTime(List<dynamic> sessions) {
    final Map<String, List<dynamic>> grouped = LinkedHashMap<String, List<dynamic>>();
    for (final session in sessions) {
      final sessionDate = DateTime.tryParse(session['latest_message_at'] ?? session['started_at'] ?? '');
      if (sessionDate != null) {
        final dateKey = _getDateLabel(sessionDate.toLocal());
        grouped.putIfAbsent(dateKey, () => []).add(session);
      }
    }
    return grouped;
  }

  Map<String, List<dynamic>> _groupByStatus(List<dynamic> sessions) {
    const order = ['In progress', 'In review', 'Done', 'Closed'];
    final Map<String, List<dynamic>> grouped = LinkedHashMap<String, List<dynamic>>();
    for (final label in order) {
      grouped[label] = [];
    }
    // Same buckets as the web's status grouping. A live session that fits no
    // named bucket (STARTING, PAUSED) files under "In progress" rather than
    // vanishing — a session the "Active" filter shows must land somewhere.
    for (final session in sessions) {
      final status = session['status'] as String? ?? '';
      if (status == 'AWAITING_INPUT') {
        grouped['In review']!.add(session);
      } else if (status == 'REVIEWED') {
        grouped['Done']!.add(session);
      } else if (isClosedStatus(status)) {
        grouped['Closed']!.add(session);
      } else {
        grouped['In progress']!.add(session);
      }
    }
    return grouped;
  }

  String _getDateLabel(DateTime date) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final sessionDate = DateTime(date.year, date.month, date.day);
    
    if (sessionDate == today) return tr().dateToday;
    if (sessionDate == today.subtract(Duration(days: 1))) return tr().dateYesterday;
    if (sessionDate.isAfter(today.subtract(Duration(days: 7)))) {
      return DateFormat.EEEE().format(date); // localized weekday
    }
    return DateFormat.MMMd().format(date); // localized month + day
  }

  // Folds that only last until the app closes (see `collapsedGroupMemoryKey`).
  final Set<String> _collapsedThisRun = {};

  /// Whether [group]'s sessions are folded under its header. Project, Status
  /// and Pinned folds are remembered across launches; every group starts open.
  /// [scope] is the machine section a group sits in (its key), so a project
  /// folded under one machine stays open under another.
  bool isGroupCollapsed(SessionGroup group, {String? scope}) {
    final key = _groupMemoryKey(group, scope);
    if (key == null) return _collapsedThisRun.contains(_scoped(group.key, scope));
    return FFAppState().userPreferences.homeCollapsedGroups.contains(key);
  }

  static String _scoped(String key, String? scope) => scope == null ? key : '$scope/$key';

  String? _groupMemoryKey(SessionGroup group, String? scope) {
    final key = collapsedGroupMemoryKey(selectedGroupBy, group);
    return key == null ? null : _scoped(key, scope);
  }

  void toggleGroupCollapsed(SessionGroup group, {String? scope}) {
    final collapse = !isGroupCollapsed(group, scope: scope);
    final key = _groupMemoryKey(group, scope);
    if (key == null) {
      final runKey = _scoped(group.key, scope);
      collapse ? _collapsedThisRun.add(runKey) : _collapsedThisRun.remove(runKey);
      return;
    }
    FFAppState().updateUserPreferences((p) =>
        p..homeCollapsedGroups = withCollapsedGroup(p.homeCollapsedGroups, key, collapse));
  }

  void selectGroupBy(String groupBy) {
    selectedGroupBy = groupBy;
    FFAppState().updateUserPreferences((p) => p..homeFilterGroupBy = groupBy);
  }

  // Filter changes can bring sessions on screen whose checkout was never
  // probed (targets are taken from the visible list only).
  void selectTab(String tab) {
    final previousFetchActiveOnly = _fetchActiveOnly;
    selectedTab = tab;
    FFAppState().updateUserPreferences((p) => p..homeFilterStatus = tab);
    // Switching between an active-only view and one that needs closed rows
    // changes the backend result set, so the offset cursor no longer lines up —
    // rewind and refetch the first page over the new set (resetWindow so the
    // old tail isn't carried across).
    if (_fetchActiveOnly != previousFetchActiveOnly) {
      _resetPagination();
      unawaited(
        _fetchAllData(showLoading: false, notifyUI: true, resetWindow: true),
      );
    }
    _refreshCheckoutBranches(onlyUnknown: true);
  }

  void selectAgentType(String agentType) {
    selectedAgentType = agentType;
    FFAppState().updateUserPreferences((p) => p..homeFilterAgentType = agentType);
    _refreshCheckoutBranches(onlyUnknown: true);
  }

  void selectDateRange(String range) {
    selectedDateRange = range;
    if (range != 'Custom') {
      customDateRange = null;
    }
    _saveDateFilter();
    _refreshCheckoutBranches(onlyUnknown: true);
  }

  void selectCustomDateRange(DateTimeRange range) {
    customDateRange = range;
    selectedDateRange = 'Custom';
    _saveDateFilter();
    _refreshCheckoutBranches(onlyUnknown: true);
  }

  void _saveDateFilter() {
    FFAppState().updateUserPreferences((p) => p
      ..homeFilterDateRange = selectedDateRange
      ..homeFilterCustomStart = customDateRange?.start.toIso8601String()
      ..homeFilterCustomEnd = customDateRange?.end.toIso8601String());
  }

  String get selectedDateFilterLabel {
    if (selectedDateRange == 'Custom' && customDateRange != null) {
      final formatter = DateFormat.MMMd();
      final startLabel = formatter.format(customDateRange!.start);
      final endLabel = formatter.format(customDateRange!.end);
      if (startLabel == endLabel) {
        return startLabel;
      }
      return '$startLabel - $endLabel';
    }
    return localizedFilterLabel(selectedDateRange);
  }

  String get dateRangeChipLabel {
    if (selectedDateRange == 'All Time' && customDateRange == null) {
      return tr().filterDate;
    }
    return selectedDateFilterLabel;
  }

  // Optimistically remove an instance from the local list (e.g. deleted from chat page).
  // Returns where it sat (-1 if absent), so a delete that fails can put it back.
  int removeInstance(String instanceId) {
    _deletedInstanceIds.add(instanceId);
    final index = agentInstances.indexWhere((instance) => instance['id'] == instanceId);
    if (index != -1) agentInstances.removeAt(index);
    final appState = FFAppState();
    appState.cachedAgentInstances = agentInstances;
    appState.cachedAgentInstancesTimestamp = DateTime.now();
    appState.clearChatDraft(instanceId);
    appState.clearChatAnnotations(instanceId);
    return index;
  }

  // Undo [removeInstance] for a delete that failed: stop filtering the session
  // out of refreshes and put it back at [index]. Restored locally rather than
  // left to a refetch, which can't bring it back while offline.
  void restoreInstance(Map<String, dynamic> instance, {int index = 0}) {
    final instanceId = instance['id']?.toString();
    if (instanceId == null) return;
    _deletedInstanceIds.remove(instanceId);
    if (agentInstances.any((i) => i is Map && i['id'] == instanceId)) return;
    agentInstances = List<dynamic>.from(agentInstances)..insert(index.clamp(0, agentInstances.length), instance);
    final appState = FFAppState();
    appState.cachedAgentInstances = agentInstances;
    appState.cachedAgentInstancesTimestamp = DateTime.now();
  }

  // Delete session/instance
  Future<bool> deleteSession(String instanceId) async {
    isPerformingAction = true;

    try {
      final success = await actions.apiDeleteAgentInstance(instanceId);
      if (success) {
        final appState = FFAppState();

        _deletedInstanceIds.add(instanceId);
        agentInstances.removeWhere((instance) => instance['id'] == instanceId);

        // Update cache to reflect deletion
        appState.cachedAgentInstances = agentInstances;
        appState.cachedAgentInstancesTimestamp = DateTime.now();

        // Clear the draft message for this session
        appState.clearChatDraft(instanceId);
        appState.clearChatAnnotations(instanceId);
        return true;
      }
      return false;
    } catch (e) {
      debugPrint('Error deleting session: $e');
      return false;
    } finally {
      isPerformingAction = false;
    }
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    _prPollTimer?.cancel();
    _pullRequests.dispose();
    _realtimeDegradedDebounceTimer?.cancel();
    _wsSubscription?.cancel();
    _messageArrivedSubscription?.cancel();
    _messageArrivedFlushTimer?.cancel();
    _machineSubscription?.cancel();
    _clockTimer?.cancel();
    _sharedPollTimer?.cancel();
    _disposed = true;
    actions.VicoaWsClient.instance.release();
  }
}

/// Maps a stored filter value (kept in English for logic/persistence) to its
/// localized display label. Brand/agent names (Claude Code, Codex, OpenCode)
/// and anything unknown (e.g. a formatted custom date range) pass through.
String localizedFilterLabel(String value) {
  final l = tr();
  switch (value) {
    case 'Project':
      return l.filterProject;
    case 'Status':
      return l.filterStatus;
    case 'Time':
      return l.filterTime;
    case 'All':
      return l.filterAll;
    case 'Active':
    case 'Not closed': // legacy stored value
      return l.filterActive;
    case 'In progress':
      return l.filterInProgress;
    case 'In review':
      return l.filterInReview;
    case 'Done':
      return l.commonDone;
    case 'Closed':
      return l.filterClosed;
    case 'Pinned':
      return l.homeGroupPinned;
    case 'No Project':
      return l.homeGroupNoProject;
    case 'All Time':
      return l.filterAllTime;
    case 'Today':
      return l.dateToday;
    case 'Last 7 Days':
      return l.filterLast7Days;
    case 'Custom Range':
      return l.filterCustomRange;
    case 'Group By':
      return l.filterGroupBy;
    case 'Filter':
      return l.filterFilter;
    case 'Date Range':
      return l.filterDateRange;
    case 'Agent Type':
      return l.filterAgentType;
    case 'Date':
      return l.filterDate;
    case 'Type':
      return l.filterType;
    case 'STATUS':
      return l.filterStatusHeader;
    case 'DATE RANGE':
      return l.filterDateRangeHeader;
    case 'AGENT TYPE':
      return l.filterAgentTypeHeader;
    case 'Display':
      return l.filterDisplay;
    case 'Machines':
      return l.filterMachines;
    default:
      return value;
  }
}
