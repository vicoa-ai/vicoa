import 'package:collection/collection.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/motion.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/pages/tasks/task_pickers.dart' show PickerOption, showAnchoredSingleSelect;

/// One setting under the picker's list: its name, what it is on, and a menu of
/// [options] on a tap. Null [onPick]: it can only be looked at.
class PickerSettingRow extends StatefulWidget {
  const PickerSettingRow({super.key, required this.label, required this.options, required this.selected, this.onPick});

  static const double height = 50.0;

  final String label;
  final List<PickerOption<String>> options;
  final String? selected;
  final ValueChanged<String>? onPick;

  @override
  State<PickerSettingRow> createState() => _PickerSettingRowState();
}

class _PickerSettingRowState extends State<PickerSettingRow> {
  final GlobalKey _anchor = GlobalKey();

  Future<void> _open() async {
    HapticFeedback.lightImpact();
    final PickerSettingRow(:options, :selected, :onPick) = widget;
    final picked = await showAnchoredSingleSelect<String>(context: context, anchorKey: _anchor, options: options, selected: selected, alignRight: true);
    if (mounted && picked != null && picked != selected) onPick?.call(picked);
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final value = widget.options.firstWhereOrNull((option) => option.value == widget.selected)?.label ?? widget.selected ?? '';
    final canPick = widget.onPick != null;
    TextStyle style(Color color) => theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 16.0, letterSpacing: 0.0, color: color);
    return Semantics(
      button: canPick,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: canPick ? _open : null,
          child: Container(
            key: _anchor,
            height: PickerSettingRow.height,
            padding: const EdgeInsets.only(left: 20.0, right: 12.0),
            decoration: BoxDecoration(border: Border(top: BorderSide(color: theme.secondaryText.withValues(alpha: 0.12)))),
            child: Row(children: [
              Text(widget.label, style: style(canPick ? theme.primaryText : theme.secondaryText)),
              const SizedBox(width: 16.0),
              Expanded(
                child: AnimatedSwitcher(
                  duration: Motion.swap,
                  layoutBuilder: (current, previous) => Stack(alignment: Alignment.centerRight, children: [...previous, if (current != null) current]),
                  child: Text(value, key: ValueKey(value), maxLines: 1, overflow: TextOverflow.ellipsis, style: style(theme.secondaryText)),
                ),
              ),
              if (canPick) ...[const SizedBox(width: 6.0), Icon(Icons.unfold_more_rounded, size: 18.0, color: theme.secondaryText)],
            ]),
          ),
        ),
      ),
    );
  }
}
