import 'package:flutter/foundation.dart';

/// App-scoped bridge that lets a route pushed above the signed-in shell (the
/// full-screen [SearchWidget]) drive that shell: switch the active tab and,
/// for tasks/automations, deep-open an item once its tab's data has loaded.
///
/// It's a tiny singleton rather than callbacks threaded down the tree because
/// the search page is pushed on the root navigator, above [MainTabsWidget], and
/// otherwise has no handle back to the live tab that owns the fully-loaded
/// model needed to open an item's detail sheet. Sessions don't go through here
/// — they're a normal pushed route ([AgentChatWidget]).
///
/// Contract:
///  * [MainTabsWidget] listens to [requestedTab] and switches when it's a valid
///    index (>= 0).
///  * The Tasks / Automations tabs listen to [openTaskId] / [openAutomationId],
///    open the matching item after ensuring their list is loaded, then reset
///    the notifier to null so the same item can be re-opened later.
class MainTabsController {
  MainTabsController._();
  static final MainTabsController instance = MainTabsController._();

  static const int agentsTab = 0;
  static const int tasksTab = 1;
  static const int automationsTab = 2;

  /// Pending tab request; -1 means none. [MainTabsWidget] resets it once
  /// honored, including a request made before the shell was built.
  final ValueNotifier<int> requestedTab = ValueNotifier<int>(-1);

  /// Item to open once its tab is ready; null when nothing is pending. The
  /// consuming tab resets this to null after handling it.
  final ValueNotifier<String?> openTaskId = ValueNotifier<String?>(null);
  final ValueNotifier<String?> openAutomationId = ValueNotifier<String?>(null);

  /// Project whose board the Tasks tab should show; null when none is pending.
  /// The Tasks tab resets it to null after narrowing its list to it.
  final ValueNotifier<String?> openTasksProjectId = ValueNotifier<String?>(null);

  /// Bumped each time the signed-in shell mounts. A push-notification tap read
  /// before then (cold start: no navigator yet, launch splash up, sign-in not
  /// restored) waits for this before it opens its target.
  final ValueNotifier<int> shellMounts = ValueNotifier<int>(0);

  /// Bumped by [showTask] and [showAutomation], so a tab can tell that a chat
  /// it opened was left for another item.
  int itemRequests = 0;

  /// Switch to the Tasks tab and open [taskId]'s detail sheet.
  void showTask(String taskId) {
    itemRequests++;
    openTaskId.value = taskId;
    requestedTab.value = tasksTab;
  }

  /// Switch to the Tasks tab, narrowed to [projectId]'s board (Home's "Shared
  /// with me" opens a project shared for its tasks this way).
  void showProjectTasks(String projectId) {
    openTasksProjectId.value = projectId;
    requestedTab.value = tasksTab;
  }

  /// Switch to the Automations tab and open [automationId]'s editor.
  void showAutomation(String automationId) {
    itemRequests++;
    openAutomationId.value = automationId;
    requestedTab.value = automationsTab;
  }
}
