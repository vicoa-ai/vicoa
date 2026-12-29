import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/motion.dart';
import '/flutter_flow/flutter_flow_theme.dart';

/// One choice in the agent picker. Null [onTap]: it can't be picked.
class PickerRow extends StatelessWidget {
  const PickerRow({super.key, required this.label, this.detail, this.leading, this.trailing, this.selected = false, this.onTap});

  static const double height = 46.0;
  static const double heightWithDetail = 56.0;

  final String label;
  final String? detail;
  final Widget? leading;
  final Widget? trailing;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final color = onTap == null && !selected ? theme.secondaryText : theme.primaryText;
    return Semantics(
      button: true,
      selected: selected,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          child: Container(
            height: detail == null ? height : heightWithDetail,
            padding: const EdgeInsets.only(left: 20.0, right: 12.0),
            child: Row(children: [
              if (leading case final leading?) ...[leading, const SizedBox(width: 12.0)],
              Expanded(
                child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 16.0, letterSpacing: 0.0, color: color)),
                  if (detail case final detail?)
                    Text(detail, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 12.5, letterSpacing: 0.0, color: theme.secondaryText)),
                ]),
              ),
              const SizedBox(width: 6.0),
              trailing ?? AnimatedOpacity(opacity: selected ? 1.0 : 0.0, duration: Motion.swap, child: Icon(Icons.check_rounded, size: 18.0, color: theme.primaryText)),
            ]),
          ),
        ),
      ),
    );
  }
}

class PickerListTitle extends StatelessWidget {
  const PickerListTitle(this.title, {super.key});

  final String title;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(20.0, 12.0, 12.0, 4.0),
      child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, letterSpacing: 0.0, color: theme.secondaryText)),
    );
  }
}

class PickerEmpty extends StatelessWidget {
  const PickerEmpty(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 20.0, vertical: 12.0),
      child: Text(text, style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 15.0, letterSpacing: 0.0, color: theme.secondaryText)),
    );
  }
}

/// A titled list that opens with row [startAt] in view.
class PickerList extends StatefulWidget {
  const PickerList({super.key, required this.title, required this.rows, this.startAt = -1, this.empty});

  final String title;
  final List<PickerRow> rows;
  final int startAt;
  final String? empty;

  @override
  State<PickerList> createState() => _PickerListState();
}

class _PickerListState extends State<PickerList> {
  static const int _rowsAbove = 3;

  double get _extent => widget.rows.any((row) => row.detail != null) ? PickerRow.heightWithDetail : PickerRow.height;

  late final ScrollController _controller = ScrollController(initialScrollOffset: widget.startAt > _rowsAbove ? (widget.startAt - _rowsAbove) * _extent : 0.0);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        PickerListTitle(widget.title),
        Expanded(
          child: widget.rows.isEmpty && widget.empty != null
              ? Align(alignment: Alignment.topLeft, child: PickerEmpty(widget.empty!))
              : ListView.builder(controller: _controller, padding: const EdgeInsets.only(bottom: 8.0), itemExtent: _extent, itemCount: widget.rows.length, itemBuilder: (_, index) => widget.rows[index]),
        ),
      ]);
}

/// A square button in the picker's top row.
class PickerTab extends StatelessWidget {
  const PickerTab({super.key, required this.label, required this.selected, required this.onTap, required this.child});

  final String label;
  final bool selected;
  final VoidCallback? onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Semantics(
      label: label,
      button: true,
      selected: selected,
      child: Center(
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(12.0),
            onTap: onTap,
            child: AnimatedContainer(
              duration: Motion.swap,
              width: 44.0,
              height: 44.0,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: theme.secondaryText.withValues(alpha: selected ? 0.14 : 0.0), borderRadius: BorderRadius.circular(12.0)),
              child: AnimatedOpacity(opacity: selected ? 1.0 : 0.7, duration: Motion.swap, child: child),
            ),
          ),
        ),
      ),
    );
  }
}
