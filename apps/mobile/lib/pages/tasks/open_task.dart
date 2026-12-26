import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_util.dart';
import '/l10n/app_localizations.dart';
import '/pages/agent_chat/agent_chat_widget.dart';
import '/pages/common/open_reference.dart';
import '/pages/common/session_actions.dart';
import '/pages/confirm_dialog/confirm_dialog_widget.dart';
import '/pages/new_session/new_session_widget.dart';
import 'task_detail_sheet.dart';
import 'task_edit_sheet.dart';
import 'tasks_model.dart';

/// A loop, not recursion: each sheet is popped before the next opens, so sheets
/// never stack up however deep you drill.
Future<void> openTaskSheet(BuildContext context, TasksModel board, dynamic task) async {
  var current = task;
  var targetMissing = false;
  while (true) {
    if (!context.mounted) return;
    var lastRead = current;
    final closed = showTaskDetailSheet(context: context, task: current, board: board, onTaskRead: (task) => lastRead = task);
    if (targetMissing) unawaited(showTaskNotFound(context));
    targetMissing = false;
    final action = await closed;
    current = lastRead;
    if (!context.mounted) return;
    // The sheet may have answered a question or moved the task.
    unawaited(board.load());
    if (action == null) return;
    if (action.startsWith('session:')) {
      if (!await openSessionChat(context, action.substring(8))) return;
      current = board.taskById(tutils.taskId(current)) ?? current;
      continue;
    }
    if (action.startsWith('open:')) {
      final target = await board.findTask(action.substring(5));
      targetMissing = target == null;
      current = target ?? current;
      continue;
    }
    switch (action) {
      case 'start':
        await _startSession(context, board, current);
        break;
      case 'edit':
        await _editTask(context, board, current);
        break;
      case 'delete':
        await _confirmDelete(context, board, current);
        break;
    }
    return;
  }
}

Future<void> showTaskNotFound(BuildContext context) => SessionActions.showSnack(context, AppLocalizations.of(context).tasksNotFound);

Future<void> _editTask(BuildContext context, TasksModel board, dynamic task) async {
  await board.firstLoad;
  if (!context.mounted) return;
  final values = await showTaskEditSheet(
    context: context,
    task: task,
    projects: board.projects,
    labels: board.labels,
  );
  if (!context.mounted || values == null || values.isEmpty) return;
  final ok = await board.updateTask(tutils.taskId(task), values);
  if (!ok && context.mounted) {
    await SessionActions.showSnack(context, AppLocalizations.of(context).tasksSaveFailed);
  }
}

Future<void> _confirmDelete(BuildContext context, TasksModel board, dynamic task) async {
  final l10n = AppLocalizations.of(context);
  final confirmed = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => Dialog(
          backgroundColor: Colors.transparent,
          child: ConfirmDialogWidget(
            title: l10n.tasksDeleteConfirmTitle,
            content: l10n.tasksDeleteConfirmBody,
          ),
        ),
      ) ??
      false;
  if (!confirmed || !context.mounted) return;
  HapticFeedback.mediumImpact();
  await board.deleteTask(tutils.taskId(task));
  if (context.mounted) {
    await SessionActions.showSnack(context, l10n.tasksTaskDeleted);
  }
}

/// The New Session page has linked the session to the task and moved the task to
/// in_progress by the time it returns. Open the chat the way Home does.
Future<void> _startSession(BuildContext context, TasksModel board, dynamic task) async {
  await board.firstLoad;
  if (!context.mounted) return;
  // Mirrors the web's start-session flow: backlog and todo sub-tasks go into the
  // prompt, and to in_progress on spawn.
  final subtasks = board.subtasksOf(tutils.taskId(task)).where((t) => tutils.taskStatus(t) == 'backlog' || tutils.taskStatus(t) == 'todo').toList();
  final result = await context.pushNamed(
    NewSessionWidget.routeName,
    extra: <String, dynamic>{
      'taskContext': {
        'taskId': tutils.taskId(task),
        'initialPrompt': tutils.composeTaskPrompt(task, subtasks: subtasks),
        'subtaskIds': subtasks.map((s) => tutils.taskId(s)).toList(),
      },
    },
  );
  if (!context.mounted) return;
  if (result is Map && result['status'] == 'success') {
    await board.load(); // reflect status → in_progress
    final instanceId = result['instanceId'];
    final instanceData = result['instanceData'];
    if (instanceId != null && context.mounted) {
      await context.pushNamed(
        AgentChatWidget.routeName,
        pathParameters: {'instanceId': instanceId.toString()},
        extra: <String, dynamic>{
          'instanceData': instanceData,
          'hasInitialPrompt': result['hasInitialPrompt'] == true,
        },
      );
      if (context.mounted) await board.load();
    }
  }
}
