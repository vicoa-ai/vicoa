import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '/custom_code/utils/automation_utils.dart' as autils;
import '/custom_code/utils/reference_items.dart';
import '/custom_code/utils/reference_links.dart';
import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_theme.dart';
import '/pages/common/open_reference.dart';

/// An in-app link drawn as a chip: the item's icon and its current title. The
/// web's twin is `components/dashboard/reference-chip.tsx`.
class ReferenceChip extends StatefulWidget {
  const ReferenceChip({super.key, required this.target, required this.label, required this.surroundingStyle, this.interactive = true});

  final ReferenceTarget target;

  /// The link's own text, shown until the item's title is known.
  final String label;

  final TextStyle surroundingStyle;

  /// False in a text field, where a tap places the caret.
  final bool interactive;

  @override
  State<ReferenceChip> createState() => _ReferenceChipState();
}

class _ReferenceChipState extends State<ReferenceChip> {
  late ValueListenable<ReferenceLookup?> _lookup = ReferenceItems.instance.watch(widget.target);

  @override
  void didUpdateWidget(ReferenceChip oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.target != widget.target) _lookup = ReferenceItems.instance.watch(widget.target);
  }

  String? _title(Map<String, dynamic> item) {
    final title = switch (widget.target.kind) {
      ReferenceKind.task => tutils.taskTitle(item),
      ReferenceKind.automation => autils.automationTitle(item),
      ReferenceKind.session => item['name']?.toString() ?? '',
    }
        .trim();
    return title.isEmpty ? null : title;
  }

  IconData get _icon => switch (widget.target.kind) {
        ReferenceKind.task => Icons.checklist_rounded,
        ReferenceKind.automation => Icons.schedule_rounded,
        ReferenceKind.session => Icons.chat_bubble_outline_rounded,
      };

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<ReferenceLookup?>(
        valueListenable: _lookup,
        builder: (context, lookup, _) => _chip(context, lookup),
      );

  Widget _chip(BuildContext context, ReferenceLookup? lookup) {
    final theme = FlutterFlowTheme.of(context);
    final item = lookup?.item;
    final unreadable = lookup != null && item == null;
    final identifier = widget.target.kind == ReferenceKind.task && item != null ? tutils.taskIdentifier(item) : null;
    final title = (item == null ? null : _title(item)) ?? widget.label.replaceFirst(RegExp('^#'), '');
    final fontSize = (widget.surroundingStyle.fontSize ?? 18.0) * 0.89;
    // A tight line keeps the chip shorter than the text's line, so chips on two
    // lines keep the paragraph's gap between them instead of touching.
    final muted = widget.surroundingStyle.copyWith(fontSize: fontSize, color: theme.secondaryText, height: 1.2, leadingDistribution: TextLeadingDistribution.even);

    final chip = Container(
      padding: const EdgeInsets.symmetric(horizontal: 6.0, vertical: 1.0),
      decoration: BoxDecoration(
        color: theme.primaryText.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(6.0),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(_icon, size: fontSize, color: theme.secondaryText),
          const SizedBox(width: 4.0),
          Flexible(
            child: Text.rich(
              TextSpan(children: [
                if (identifier != null) TextSpan(text: '$identifier '),
                TextSpan(text: title, style: unreadable ? null : TextStyle(color: widget.surroundingStyle.color)),
              ]),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: muted,
            ),
          ),
        ],
      ),
    );
    if (!widget.interactive) return IgnorePointer(child: chip);
    return Semantics(
      link: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () {
          HapticFeedback.lightImpact();
          followReferenceLink(context, widget.target);
        },
        child: chip,
      ),
    );
  }
}

/// The paragraph scales an inline widget as a whole, so the chip must not scale
/// its own text as well.
InlineSpan referenceChipSpan(ReferenceTarget target, String label, TextStyle surroundingStyle, {bool interactive = true}) => WidgetSpan(
      alignment: PlaceholderAlignment.middle,
      style: surroundingStyle,
      child: MediaQuery.withNoTextScaling(
        child: ReferenceChip(target: target, label: label, surroundingStyle: surroundingStyle, interactive: interactive),
      ),
    );
