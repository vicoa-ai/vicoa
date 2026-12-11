import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:vicoa/flutter_flow/flutter_flow_icon_button.dart';

// Home's + button opens a page from a FlutterFlowIconButton, which ignores
// taps until its handler returns. A notification tap resets the stack with a
// `go`, and go_router drops the pushed page without completing its future.
GoRouter _router({required bool waitForPage}) => GoRouter(
      initialLocation: '/home',
      routes: [
        GoRoute(
          path: '/home',
          builder: (context, _) => Scaffold(
            body: Center(
              child: FlutterFlowIconButton(
                icon: const Icon(Icons.add_rounded),
                onPressed: waitForPage ? () async => context.push('/page') : () => unawaited(context.push('/page')),
              ),
            ),
          ),
        ),
        GoRoute(path: '/page', builder: (_, __) => const Scaffold(body: Text('page'))),
      ],
    );

Future<void> _openResetAndTapAgain(WidgetTester tester, GoRouter router) async {
  await tester.pumpWidget(MaterialApp.router(routerConfig: router));
  await tester.tap(find.byIcon(Icons.add_rounded));
  await tester.pumpAndSettle();
  expect(find.text('page'), findsOneWidget);

  // What a notification tap does: back to Home, the same page as before.
  router.go('/home');
  await tester.pumpAndSettle();
  expect(find.text('page'), findsNothing);

  await tester.tap(find.byIcon(Icons.add_rounded));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a button that waits on its page goes dead after a reset', (tester) async {
    await _openResetAndTapAgain(tester, _router(waitForPage: true));
    expect(find.text('page'), findsNothing);
  });

  testWidgets('a button that does not wait still opens its page after a reset', (tester) async {
    await _openResetAndTapAgain(tester, _router(waitForPage: false));
    expect(find.text('page'), findsOneWidget);
  });
}
