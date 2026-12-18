import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '/custom_code/utils/automation_utils.dart' as autils;
import '/custom_code/utils/reference_items.dart';
import '/custom_code/utils/reference_links.dart';
import '/flutter_flow/flutter_flow_util.dart';
import '/index.dart';
import '/l10n/app_localizations.dart';
import '/pages/automations/automations_model.dart';
import '/pages/automations/open_automation.dart';
import '/pages/common/session_actions.dart';
import '/pages/main_tabs/main_tabs_controller.dart';
import '/pages/tasks/open_task.dart';
import '/pages/tasks/tasks_model.dart';

void followReferenceLink(BuildContext context, ReferenceTarget target) {
  _swallowSecondTap(context);
  final open = ReferenceLinkScope.maybeOf(context);
  open == null ? unawaited(openReference(context, target)) : open(target);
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

/// Opens [target] on top of the page the link is on, so closing it returns there.
Future<void> openReference(BuildContext context, ReferenceTarget target) async {
  switch (target.kind) {
    case ReferenceKind.session:
      await openSessionChat(context, target.id);
    case ReferenceKind.task:
      await _openTask(ModalRoute.of(context), target);
    case ReferenceKind.automation:
      await _openAutomation(ModalRoute.of(context), target);
  }
}

Future<void> _openTask(ModalRoute<Object?>? page, ReferenceTarget target) async {
  // The copy its chip shows is enough: the sheet reloads the task itself.
  final task = await ReferenceItems.instance.read(target);
  final context = _contextOnTop(page);
  if (context == null || !context.mounted) return;
  if (task == null) return showTaskNotFound(context);
  final board = TasksModel.ofTab ?? TasksModel();
  unawaited(board.load());
  await openTaskSheet(context, board, task);
  unawaited(ReferenceItems.instance.refresh(target));
}

Future<void> _openAutomation(ModalRoute<Object?>? page, ReferenceTarget target) async {
  final ofTab = AutomationsModel.ofTab;
  final model = ofTab ?? AutomationsModel();
  final catalog = ofTab == null ? model.loadCatalog() : null;
  final automation = await ReferenceItems.instance.refresh(target);
  await catalog;
  final context = _contextOnTop(page);
  if (context == null || !context.mounted) return;
  if (automation == null || autils.isCollaboratorsAutomation(automation)) return SessionActions.showSnack(context, AppLocalizations.of(context).automationsNotFound);
  await openAutomationEditor(context, model, automation);
  unawaited(ReferenceItems.instance.refresh(target));
}

/// [page]'s context, not the link's: that may have scrolled out of the list
/// while the item was read.
BuildContext? _contextOnTop(ModalRoute<Object?>? page) => page != null && page.isCurrent ? page.subtreeContext : null;

/// Opens a session's chat and answers once it has closed: true when the user
/// came back from it, false when the app left for somewhere else.
///
/// Never two chats of one session: they would share one entry in
/// `VicoaWsClient`'s watch list, and closing the top one would stop live
/// updates in the other.
Future<bool> openSessionChat(BuildContext context, String id) async {
  final tabs = MainTabsController.instance;
  final open = _openChatKey(GoRouter.of(context), id);
  if (open != null) {
    tabs.jumps++;
    Navigator.of(context).popUntil((route) => switch (route.settings) {
          Page(:final key) => key == open,
          _ => false,
        });
    return false;
  }
  final jumps = tabs.jumps;
  await context.pushNamed(
    AgentChatWidget.routeName,
    pathParameters: {'instanceId': id},
    extra: <String, dynamic>{
      kTransitionInfoKey: const TransitionInfo(
        hasTransition: true,
        transitionType: PageTransitionType.rightToLeft,
      ),
    },
  );
  // Until the closed chat has left go_router's stack, a sheet opened over the
  // page below would be dropped along with it.
  await WidgetsBinding.instance.endOfFrame;
  return tabs.jumps == jumps;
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

/// Overrides how the in-app links drawn inside it open.
class ReferenceLinkScope extends InheritedWidget {
  const ReferenceLinkScope({super.key, required this.onOpen, required super.child});

  final ValueChanged<ReferenceTarget> onOpen;

  static ValueChanged<ReferenceTarget>? maybeOf(BuildContext context) => context.getInheritedWidgetOfExactType<ReferenceLinkScope>()?.onOpen;

  @override
  bool updateShouldNotify(ReferenceLinkScope oldWidget) => false;
}
