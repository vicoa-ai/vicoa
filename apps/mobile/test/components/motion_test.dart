import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/components/motion.dart';

Widget _app(Widget child, {bool reduced = false}) => MaterialApp(
      home: MediaQuery(
        data: MediaQueryData(disableAnimations: reduced),
        child: Align(alignment: Alignment.topLeft, child: child),
      ),
    );

const _row = SizedBox(key: ValueKey('row'), width: 100.0, height: 80.0);

Widget _collapse(bool open, {bool reduced = false}) => _app(Collapse(open: open, builder: (_) => _row), reduced: reduced);

double _opacityOf(WidgetTester tester, Finder child) => tester.widget<FadeTransition>(find.ancestor(of: child, matching: find.byType(FadeTransition)).first).opacity.value;

void main() {
  group('Collapse', () {
    testWidgets('open on first build is simply there', (tester) async {
      await tester.pumpWidget(_collapse(true));
      expect(tester.getSize(find.byType(Collapse)).height, 80.0);
      expect(tester.hasRunningAnimations, isFalse);
    });

    testWidgets('grows open, folds shut, then builds nothing', (tester) async {
      await tester.pumpWidget(_collapse(false));
      expect(find.byKey(const ValueKey('row')), findsNothing);

      await tester.pumpWidget(_collapse(true));
      await tester.pump(const Duration(milliseconds: 40));
      expect(tester.getSize(find.byType(Collapse)).height, inExclusiveRange(0.0, 80.0));
      await tester.pumpAndSettle();
      expect(tester.getSize(find.byType(Collapse)).height, 80.0);

      await tester.pumpWidget(_collapse(false));
      await tester.pump(const Duration(milliseconds: 40));
      expect(find.byKey(const ValueKey('row')), findsOneWidget);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('row')), findsNothing);
    });

    testWidgets('jumps when motion is reduced', (tester) async {
      await tester.pumpWidget(_collapse(false, reduced: true));
      await tester.pumpWidget(_collapse(true, reduced: true));
      expect(tester.getSize(find.byType(Collapse)).height, 80.0);
      expect(tester.hasRunningAnimations, isFalse);
    });
  });

  testWidgets('FadeIn plays as it is built, and holds still when told to', (tester) async {
    await tester.pumpWidget(_app(const FadeIn(play: false, child: _row)));
    expect(tester.hasRunningAnimations, isFalse);
    expect(_opacityOf(tester, find.byKey(const ValueKey('row'))), 1.0);

    await tester.pumpWidget(_app(const FadeIn(key: ValueKey('opened'), child: _row)));
    await tester.pump(const Duration(milliseconds: 60));
    expect(_opacityOf(tester, find.byKey(const ValueKey('row'))), inExclusiveRange(0.0, 1.0));
    expect(tester.getSize(find.byType(FadeIn)).height, 80.0);
  });

  testWidgets('LoadedBody drops the spinner and fades the content in', (tester) async {
    Widget body(bool loading) => _app(LoadedBody(loading: loading, child: loading ? const Text('spinner') : const Text('content')));
    await tester.pumpWidget(body(true));
    await tester.pumpWidget(body(false));
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.text('spinner'), findsNothing);
    expect(_opacityOf(tester, find.text('content')), lessThan(1.0));
    await tester.pumpAndSettle();
    expect(_opacityOf(tester, find.text('content')), 1.0);
  });

  testWidgets('IconSwap plays only when its state changes', (tester) async {
    Widget icon(bool copied) => _app(IconSwap(state: copied, child: Icon(copied ? Icons.check_rounded : Icons.copy_rounded)));
    await tester.pumpWidget(icon(false));
    await tester.pumpWidget(icon(false));
    expect(tester.hasRunningAnimations, isFalse);
    await tester.pumpWidget(icon(true));
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byIcon(Icons.copy_rounded), findsOneWidget);
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.copy_rounded), findsNothing);
  });

  testWidgets('a menu is gone before its route is', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => TextButton(
          onPressed: () => showGeneralDialog<void>(
            context: context,
            barrierDismissible: true,
            barrierLabel: 'close',
            transitionDuration: Motion.surface,
            transitionBuilder: menuFade,
            pageBuilder: (_, __, ___) => const Center(child: Text('menu')),
          ),
          child: const Text('open'),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(_opacityOf(tester, find.text('menu')), 1.0);

    await tester.tapAt(const Offset(4.0, 4.0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 150));
    expect(_opacityOf(tester, find.text('menu')), 0.0);
    await tester.pumpAndSettle();
    expect(find.text('menu'), findsNothing);
  });
}
