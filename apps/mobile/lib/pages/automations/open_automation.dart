import 'package:flutter/material.dart';

import '/custom_code/utils/automation_utils.dart' as autils;
import '/l10n/app_localizations.dart';
import '/pages/common/open_reference.dart';
import '/pages/common/session_actions.dart';
import 'automation_edit_sheet.dart';
import 'automations_model.dart';

Future<void> openAutomationEditor(BuildContext context, AutomationsModel model, dynamic automation) async {
  final body = await showAutomationEditSheet(
    context: context,
    automation: automation,
    machines: model.machines,
    catalog: model.agentCatalog,
    onOpenInstance: (instanceId) => openSessionChat(context, instanceId),
  );
  if (!context.mounted || body == null) return;
  final updated = await model.updateAutomation(autils.automationId(automation), autils.automationEditBody(automation, body));
  if (updated == null && context.mounted) {
    await SessionActions.showSnack(context, AppLocalizations.of(context).automationsSaveFailed);
  }
}
