import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/agent_model_picker/agent_model_picker.dart';
import '/components/agent_model_picker/agent_picker_data.dart';
import '/components/agent_type_icon/agent_type_icon_widget.dart';
import '/components/principal_avatar/principal_avatar.dart';
import '/flutter_flow/flutter_flow_theme.dart';

/// What an automation runs on, for its Agent row. A saved agent is named
/// without its settings: a run takes them as they are when it fires.
class AutomationAgentValue extends StatelessWidget {
  const AutomationAgentValue({super.key, required this.data});

  final AgentPickerData data;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final style = theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), letterSpacing: 0.0, color: theme.secondaryText);
    final saved = data.saved?.selected;
    final mode = data.mode?.modes.where((mode) => mode.id == data.mode?.selected).firstOrNull;
    Widget text(String value) => Text(value, maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
    return Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
      Row(mainAxisAlignment: MainAxisAlignment.end, spacing: 6.0, children: [
        if (saved != null) ...[
          SavedAgentAvatar(profile: saved, size: PrincipalAvatarSize.xs),
          Flexible(child: text(profileNameOf(saved))),
        ] else ...[
          AgentTypeIconWidget(agentTypeName: data.current.id, size: 15.0),
          Flexible(child: text([data.current.modelLabel, data.current.effortText].nonNulls.join(' '))),
        ],
      ]),
      if (mode != null) Text(mode.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, letterSpacing: 0.0, color: theme.secondaryText)),
    ]);
  }
}
