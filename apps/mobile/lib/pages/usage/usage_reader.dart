import 'dart:async';

import 'package:flutter/material.dart';

import 'global_usage_source.dart';

class UsageReader extends StatefulWidget {
  const UsageReader({super.key, this.source, required this.builder});

  final GlobalUsageSource? source;
  final Widget Function(BuildContext context, GlobalUsageSource usage) builder;

  @override
  State<UsageReader> createState() => _UsageReaderState();
}

class _UsageReaderState extends State<UsageReader> with WidgetsBindingObserver {
  late final GlobalUsageSource _source = widget.source ?? GlobalUsageSource.instance;
  late final VoidCallback _leave;
  late final Timer _clock;
  bool _onScreen = false;

  bool get _inForeground {
    final state = WidgetsBinding.instance.lifecycleState;
    return state == null || state == AppLifecycleState.resumed;
  }

  @override
  void initState() {
    super.initState();
    _leave = _source.addReader();
    WidgetsBinding.instance.addObserver(this);
    _clock = Timer.periodic(const Duration(seconds: 15), (_) {
      if (_onScreen && _inForeground) _source.poll();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final wasOnScreen = _onScreen;
    final routeOnTop = ModalRoute.isCurrentOf(context) ?? true;
    final tabShowing = Visibility.of(context);
    _onScreen = routeOnTop && tabShowing;
    if (_onScreen && !wasOnScreen && _inForeground) _source.onReturn();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _onScreen) _source.onReturn();
  }

  @override
  void dispose() {
    _clock.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _leave();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: _source, builder: (context, _) => widget.builder(context, _source));
}
