import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '/custom_code/utils/reference_links.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/index.dart';
import '/pages/main_tabs/main_tabs_controller.dart';

void followReferenceLink(BuildContext context, ReferenceTarget target) {
  _swallowSecondTap(context);
  final open = ReferenceLinkScope.maybeOf(context);
  open == null ? openReference(context, target) : open(target);
}

/// The second tap of a double tap would land on what the first one opened: on
/// the barrier of a task sheet still sliding in, it closes the sheet.
void _swallowSecondTap(BuildContext context) {
  final shield = OverlayEntry(builder: (_) => const AbsorbPointer());
  Overlay.of(context, rootOverlay: true).insert(shield);
  Timer(kDoubleTapTimeout, () {
    shield
      ..remove()
      ..dispose();
  });
}

void openReference(BuildContext context, ReferenceTarget target) {
  switch (target.kind) {
    case ReferenceKind.session:
      _openSession(context, target.id);
    case ReferenceKind.task:
      _openInTabs(context, () => MainTabsController.instance.showTask(target.id));
    case ReferenceKind.automation:
      _openInTabs(context, () => MainTabsController.instance.showAutomation(target.id));
  }
}

/// Never two chats of one session: they would share one entry in
/// `VicoaWsClient`'s watch list, and closing the top one would stop live
/// updates in the other.
void _openSession(BuildContext context, String id) {
  final open = _openChatKey(GoRouter.of(context), id);
  if (open != null) {
    Navigator.of(context).popUntil((route) => switch (route.settings) {
          Page(:final key) => key == open,
          _ => false,
        });
    return;
  }
  context.pushNamed(
    AgentChatWidget.routeName,
    pathParameters: {'instanceId': id},
    extra: <String, dynamic>{
      kTransitionInfoKey: const TransitionInfo(
        hasTransition: true,
        transitionType: PageTransitionType.rightToLeft,
      ),
    },
  );
}

LocalKey? _openChatKey(GoRouter router, String instanceId) {
  for (final match in router.routerDelegate.currentConfiguration.matches) {
    final route = match.route;
    if (match is ImperativeRouteMatch &&
        route is GoRoute &&
        route.name == AgentChatWidget.routeName &&
        match.matches.pathParameters['instanceId'] == instanceId) {
      return match.pageKey;
    }
  }
  return null;
}

/// The request waits for the next frame, when the closed pages have left
/// go_router's stack: a sheet opened earlier would be dropped along with them.
void _openInTabs(BuildContext context, VoidCallback request) {
  final router = GoRouter.of(context);
  Navigator.of(context).popUntil((route) => route.isFirst);
  WidgetsBinding.instance.addPostFrameCallback((_) {
    request();
    final noTabsUnderneath = MainTabsController.instance.requestedTab.value >= 0;
    if (noTabsUnderneath) router.goNamed(HomeWidget.routeName);
  });
}

/// Overrides how the in-app links drawn inside it open.
class ReferenceLinkScope extends InheritedWidget {
  const ReferenceLinkScope({super.key, required this.onOpen, required super.child});

  final ValueChanged<ReferenceTarget> onOpen;

  static ValueChanged<ReferenceTarget>? maybeOf(BuildContext context) => context.getInheritedWidgetOfExactType<ReferenceLinkScope>()?.onOpen;

  @override
  bool updateShouldNotify(ReferenceLinkScope oldWidget) => false;
}
