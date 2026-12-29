import 'package:flutter/material.dart';

/// The timings and named effects the app shares, so a menu, a dialog and a
/// folding section move like one product. The web twin is
/// `apps/web/styles/motion.css`.
///
/// Opening is slower than closing, and nothing bounces on its way out. With
/// "Reduce Motion" on, a state change still fades but nothing travels.
abstract final class Motion {
  static const Duration surface = Duration(milliseconds: 220);
  static const Duration swap = Duration(milliseconds: 200);
  static const Duration reveal = Duration(milliseconds: 250);
  static const Duration collapse = Duration(milliseconds: 240);
  static const Duration chevron = Duration(milliseconds: 200);

  static const Curve smooth = Cubic(0.22, 1.0, 0.36, 1.0);

  /// Overshoots a little. For something small landing in place.
  static const Curve pop = Cubic(0.34, 1.36, 0.64, 1.0);

  static bool reduced(BuildContext context) => MediaQuery.maybeDisableAnimationsOf(context) ?? false;
}

/// How far into a closing [Motion.surface] transition the surface is gone: a
/// route has one duration for both ways, and closing takes 140 of the 220 ms.
const Curve _surfaceOut = Interval(1.0 - 140.0 / 220.0, 1.0);

/// The `transitionBuilder` of a menu opened with `showGeneralDialog`. Pair it
/// with `transitionDuration: Motion.surface`, and wrap the menu's own box in
/// [SurfaceEntrance.menu].
Widget menuFade(BuildContext _, Animation<double> animation, Animation<double> __, Widget child) =>
    FadeTransition(opacity: CurvedAnimation(parent: animation, curve: Curves.easeOut, reverseCurve: _surfaceOut), child: child);

/// Wraps the box of a menu or a centered dialog, so it grows into place while
/// its route fades it in. Outside a route it draws [child] as is.
class SurfaceEntrance extends StatelessWidget {
  const SurfaceEntrance.dialog({super.key, required this.child})
      : from = 0.96,
        alignment = Alignment.center;

  /// [alignment] is the corner of the menu nearest the button it opened from.
  const SurfaceEntrance.menu({super.key, required this.alignment, required this.child}) : from = 0.94;

  final double from;
  final Alignment alignment;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final animation = ModalRoute.of(context)?.animation;
    if (animation == null || Motion.reduced(context)) return child;
    final scale = CurvedAnimation(parent: animation, curve: Motion.smooth, reverseCurve: _surfaceOut);
    return ScaleTransition(scale: Tween<double>(begin: from, end: 1.0).animate(scale), alignment: alignment, child: child);
  }
}

/// A section that grows open and folds shut. Closed, it builds nothing; open on
/// first build, it is simply there.
///
/// Not for the chat transcript, which pins its scroll position by row height:
/// use [FadeIn] there.
class Collapse extends StatefulWidget {
  const Collapse({super.key, required this.open, this.axis = Axis.vertical, required this.builder});

  final bool open;
  final Axis axis;
  final WidgetBuilder builder;

  @override
  State<Collapse> createState() => _CollapseState();
}

class _CollapseState extends State<Collapse> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(vsync: this, duration: Motion.collapse, value: widget.open ? 1.0 : 0.0);
  late final CurvedAnimation _curved = CurvedAnimation(parent: _controller, curve: Motion.smooth, reverseCurve: Motion.smooth.flipped);

  @override
  void didUpdateWidget(Collapse oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.open == oldWidget.open) return;
    if (Motion.reduced(context)) {
      _controller.value = widget.open ? 1.0 : 0.0;
    } else {
      widget.open ? _controller.forward() : _controller.reverse();
    }
  }

  @override
  void dispose() {
    _curved.dispose();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _controller,
        builder: (context, _) => _controller.isDismissed
            ? const SizedBox.shrink()
            : SizeTransition(sizeFactor: _curved, axis: widget.axis, alignment: widget.axis == Axis.vertical ? Alignment.topCenter : Alignment.centerLeft, child: FadeTransition(opacity: _curved, child: widget.builder(context))),
      );
}

/// Fades [child] in as it is built, unless [play] is false. A row of a recycled
/// list passes whether the user just opened it, so that scrolling it back into
/// view does not replay.
class FadeIn extends StatefulWidget {
  const FadeIn({super.key, this.play = true, required this.child});

  final bool play;
  final Widget child;

  @override
  State<FadeIn> createState() => _FadeInState();
}

class _FadeInState extends State<FadeIn> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(vsync: this, duration: Motion.reveal, value: widget.play ? 0.0 : 1.0);

  @override
  void initState() {
    super.initState();
    if (widget.play) _controller.forward();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FadeTransition(opacity: _controller, child: widget.child);
}

/// A small control that floats over content (the jump-to-latest button): it pops
/// in and out in place. Hidden, it takes no taps and is not read out.
class FloatingAppear extends StatelessWidget {
  const FloatingAppear({super.key, required this.shown, required this.child});

  final bool shown;
  final Widget child;

  @override
  Widget build(BuildContext context) => IgnorePointer(
        ignoring: !shown,
        child: ExcludeSemantics(
          excluding: !shown,
          child: AnimatedOpacity(
            opacity: shown ? 1.0 : 0.0,
            duration: Motion.swap,
            child: AnimatedScale(scale: shown || Motion.reduced(context) ? 1.0 : 0.9, duration: Motion.swap, curve: Motion.smooth, child: child),
          ),
        ),
      );
}

/// Two or more icons sharing one slot: when [state] changes, the new one pops in
/// as the old one shrinks away. [state] names what [child] shows.
class IconSwap extends StatelessWidget {
  const IconSwap({super.key, required this.state, required this.child});

  final Object state;
  final Widget child;

  @override
  Widget build(BuildContext context) => AnimatedSwitcher(
        duration: Motion.swap,
        switchInCurve: Curves.easeOut,
        switchOutCurve: Curves.easeIn,
        transitionBuilder: (child, animation) => FadeTransition(
          opacity: animation,
          child: Motion.reduced(context) ? child : ScaleTransition(scale: Tween<double>(begin: 0.4, end: 1.0).animate(animation), child: child),
        ),
        child: KeyedSubtree(key: ValueKey(state), child: child),
      );
}

/// The body of a page that loads: whatever replaces the spinner fades in. A page
/// painted from the cache never was [loading], so it is there at once.
class LoadedBody extends StatelessWidget {
  const LoadedBody({super.key, required this.loading, required this.child});

  final bool loading;
  final Widget child;

  @override
  Widget build(BuildContext context) => AnimatedSwitcher(
        duration: Motion.reveal,
        reverseDuration: Duration.zero,
        layoutBuilder: (current, previous) => Stack(fit: StackFit.passthrough, children: [...previous, if (current != null) current]),
        child: KeyedSubtree(key: ValueKey(loading), child: child),
      );
}
