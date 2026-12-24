import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '/flutter_flow/flutter_flow_util.dart';
import '/index.dart';
import '/pages/main_tabs/main_tabs_controller.dart';

/// Opens what a tapped notification is about.
void navigateFromNotification(Map<String, dynamic> data) {
  final BuildContext? context = appNavigatorKey.currentContext;
  if (context == null) {
    if (kDebugMode) {
      print('Navigation context not available');
    }
    return;
  }

  // Handle different notification types based on data
  final String? type = data['type'];
  final String? instanceId = data['instance_id'] ?? data['instanceId'];

  switch (type) {
    case 'new_question':
    case 'new_step':
      if (instanceId != null) {
        unawaited(_openSessionFromNotification(instanceId));
      }
      break;
    case 'task_assigned':
    case 'task_question':
    case 'task_mentioned':
      // Someone handed this person a task, an agent asked them a question
      // on one, or someone @mentioned them: land on the Tasks tab with its
      // detail open. The Tasks tab opens the pending id once its list has
      // loaded, so a cold start works the same.
      final String? taskId = data['taskId'] ?? data['task_id'];
      unawaited(_openTaskFromNotification(taskId));
      break;
    case 'credit_update':
      context.go('/profile/usage-credits');
      break;
    case 'activation_nudge':
      // Re-engagement nudge for signups who haven't connected a computer yet:
      // land them on Start Session, which hosts ConnectComputerWidget.
      context.go('/start-session');
      break;
    default:
      context.go('/home');
      break;
  }
}

/// Keeps the tabs when they are under the current page: a reset to Home builds
/// new ones, and the old ones, still mounted while they leave, would take the
/// request.
Future<void> _openTaskFromNotification(String? taskId) async {
  final context = appNavigatorKey.currentContext;
  final navigator = appNavigatorKey.currentState;
  if (context == null || navigator == null) return;
  if (_tabsAtBottom(context)) {
    navigator.popUntil((route) => route.isFirst);
  } else {
    context.goNamed(HomeWidget.routeName);
  }
  // Until a closed chat has left go_router's stack, a sheet opened over the
  // tabs would be dropped along with it.
  await WidgetsBinding.instance.endOfFrame;
  if (taskId != null && taskId.isNotEmpty) {
    MainTabsController.instance.showTask(taskId);
  }
}

bool _tabsAtBottom(BuildContext context) {
  final matches = GoRouter.of(context).routerDelegate.currentConfiguration.matches;
  final bottom = matches.isEmpty ? null : matches.first.route;
  return bottom is GoRoute && mainTabsPaths.contains(bottom.path);
}

// Guards against two tap entry points (getInitialMessage + onMessageOpenedApp)
// racing to open the same session twice.
bool _openingSessionFromNotification = false;

/// Open an agent session from a notification: reset the stack to Home (the
/// chat's back destination) and push the chat straight away. The chat page
/// owns what can go wrong from there (loading, a failed load with Retry, a
/// session that no longer exists), so nothing here waits on the network.
Future<void> _openSessionFromNotification(String instanceId) async {
  if (_openingSessionFromNotification) return;
  _openingSessionFromNotification = true;
  try {
    appNavigatorKey.currentContext?.goNamed(HomeWidget.routeName);
    // Let the reset land first: a push in the same frame is computed from
    // the old stack and would undo it.
    await WidgetsBinding.instance.endOfFrame;

    final context = appNavigatorKey.currentContext;
    if (context == null || !context.mounted) return;
    final cached = _cachedInstance(instanceId);
    context.pushNamed(
      AgentChatWidget.routeName,
      pathParameters: {
        'instanceId': instanceId,
      },
      extra: <String, dynamic>{
        // The row Home last saw, so the header renders at once; the chat
        // page refreshes it from the API on open.
        if (cached != null) 'instanceData': cached,
        kTransitionInfoKey: const TransitionInfo(
          hasTransition: true,
          transitionType: PageTransitionType.rightToLeft,
        ),
      },
    );
  } finally {
    _openingSessionFromNotification = false;
  }
}

Map<String, dynamic>? _cachedInstance(String instanceId) {
  for (final instance in FFAppState().cachedAgentInstances) {
    if (instance is Map && instance['id']?.toString() == instanceId) {
      return Map<String, dynamic>.from(instance);
    }
  }
  return null;
}
