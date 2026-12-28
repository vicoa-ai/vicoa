import 'dart:math' as math;

import 'package:flutter/material.dart';

/// Fades [child], a list that scrolls sideways, at an edge that has more behind
/// it.
class _FadingEdges extends StatefulWidget {
  const _FadingEdges({required this.child});

  final Widget child;

  @override
  State<_FadingEdges> createState() => _FadingEdgesState();
}

class _FadingEdgesState extends State<_FadingEdges> {
  static const double _fade = 28.0;

  double _before = 0.0;
  double _after = 0.0;

  bool _onMetrics(ScrollMetrics metrics) {
    final before = (metrics.extentBefore / _fade).clamp(0.0, 1.0);
    final after = (metrics.extentAfter / _fade).clamp(0.0, 1.0);
    if (before == _before && after == _after) return false;
    setState(() {
      _before = before;
      _after = after;
    });
    return false;
  }

  @override
  Widget build(BuildContext context) => NotificationListener<ScrollMetricsNotification>(
        onNotification: (notification) => _onMetrics(notification.metrics),
        child: NotificationListener<ScrollNotification>(
          onNotification: (notification) => _onMetrics(notification.metrics),
          child: ShaderMask(
            blendMode: BlendMode.dstIn,
            shaderCallback: (bounds) {
              final edge = (_fade / bounds.width).clamp(0.0, 0.5);
              return LinearGradient(
                colors: [Colors.black.withValues(alpha: 1.0 - _before), Colors.black, Colors.black, Colors.black.withValues(alpha: 1.0 - _after)],
                stops: [0.0, edge, 1.0 - edge, 1.0],
              ).createShader(bounds);
            },
            child: widget.child,
          ),
        ),
      );
}

/// Equally wide items that scroll sideways. Opens with item [startAt] in view.
/// Items that don't all fit are spread to cut one in half at the edge, so there
/// is something to scroll for.
class ScrollRow extends StatefulWidget {
  const ScrollRow({super.key, required this.itemExtent, required this.children, this.startAt = 0});

  final double itemExtent;
  final List<Widget> children;
  final int startAt;

  @override
  State<ScrollRow> createState() => _ScrollRowState();
}

class _ScrollRowState extends State<ScrollRow> {
  ScrollController? _controller;

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  double _extentIn(double width) {
    if (widget.children.length * widget.itemExtent <= width) return widget.itemExtent;
    return width / ((width / widget.itemExtent - 0.5).floor() + 0.5);
  }

  Widget _list(double width) {
    final extent = _extentIn(width);
    final furthest = math.max(0.0, widget.children.length * extent - width);
    return ListView(
      controller: _controller ??= ScrollController(initialScrollOffset: ((widget.startAt - 2) * extent).clamp(0.0, furthest)),
      scrollDirection: Axis.horizontal,
      itemExtent: extent,
      children: widget.children,
    );
  }

  @override
  Widget build(BuildContext context) => _FadingEdges(child: LayoutBuilder(builder: (context, constraints) => _list(constraints.maxWidth)));
}
