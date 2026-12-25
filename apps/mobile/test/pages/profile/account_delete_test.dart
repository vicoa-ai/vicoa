import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:hive/hive.dart';
import 'package:provider/provider.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/auth/supabase_auth/supabase_user_provider.dart';
import 'package:vicoa/backend/push_notifications/notification_util.dart';
import 'package:vicoa/custom_code/actions/index.dart' as actions;
import 'package:vicoa/flutter_flow/nav/nav.dart';
import 'package:vicoa/index.dart';
import 'package:vicoa/l10n/app_localizations.dart';

import '../../support/fake_vicoa_api.dart';

const _delete = 'DELETE /api/v1/auth/me';
const _notDeleted = 'Your account was not deleted. Please try again.';

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(() async {
    await signInForTests();
    Hive.init(Directory.systemTemp.createTempSync('account_delete_test').path);
    // In memory, so the sign-out's cache wipe needs no file IO.
    await Hive.openBox<String>('files_cache_v1', bytes: Uint8List(0));
  });

  setUp(() async {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    // Only the cache wipe's two folders: google_fonts' lookup stays
    // unanswered, as in the other widget tests, or its missing fonts fail them.
    const wiped = {'getApplicationDocumentsDirectory', 'getApplicationCacheDirectory'};
    messenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (call) => wiped.contains(call.method) ? Future.value() : Completer<Object?>().future,
    );
    await restoreTestSession();
    currentUser = VicoaSupabaseUser(Supabase.instance.client.auth.currentUser);
    notificationHandler.fcmTokenForTesting = 'device-token';
  });

  bool signedIn() => Supabase.instance.client.auth.currentSession != null;
  int deletesSent(FakeVicoaApi api) => api.requests.where((key) => key == _delete).length;

  Future<GoRouter> openAccount(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1200, 4000);
    addTearDown(tester.view.reset);
    final router = GoRouter(routes: [
      GoRoute(path: '/', builder: (_, __) => const Scaffold(body: Text('profile'))),
      GoRoute(name: AccountWidget.routeName, path: AccountWidget.routePath, builder: (_, __) => const AccountWidget()),
      GoRoute(
        name: AuthOptionsWidget.routeName,
        path: AuthOptionsWidget.routePath,
        builder: (_, __) => const Scaffold(body: Text('signed out home')),
      ),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(
      value: FFAppState(),
      child: MaterialApp.router(
        routerConfig: router,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
      ),
    ));
    unawaited(router.push(AccountWidget.routePath));
    await tester.pumpAndSettle();
    return router;
  }

  Future<void> tapDelete(WidgetTester tester) async {
    await tester.tap(find.text('Delete Account'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
  }

  Future<void> confirmDelete(WidgetTester tester) async {
    await tapDelete(tester);
    await tester.tap(find.text('Confirm'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
  }

  // The auth client's sign-out finishes on the real event loop, which the
  // test clock never turns: give it turns until [finder] shows.
  Future<void> pumpUntil(WidgetTester tester, Finder finder) async {
    for (var i = 0; i < 50 && finder.evaluate().isEmpty; i++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  for (final (name, body) in [
    ('a 200', <String, Object>{'message': 'User account successfully deleted'}),
    ('a 200 saying 207', <String, Object>{'message': 'deleted from database only', 'status_code': 207}),
  ]) {
    testWidgets('$name signs out once the server has deleted the account', (tester) async {
      final api = FakeVicoaApi()..responses[_delete] = body;
      await api.run(() async {
        await openAccount(tester);
        await confirmDelete(tester);
        await pumpUntil(tester, find.text('signed out home'));
      });

      expect(deletesSent(api), 1);
      expect(find.text('signed out home'), findsOneWidget);
      expect(signedIn(), isFalse);
      expect(notificationHandler.fcmToken, isNull);
    });
  }

  for (final (name, failure) in [
    ('a 500', 500 as Object),
    ('a request that throws', TimeoutException('no answer') as Object),
  ]) {
    testWidgets('$name keeps the person signed in and says the account was not deleted', (tester) async {
      final api = FakeVicoaApi()..failures[_delete] = failure;
      await api.run(() async {
        await openAccount(tester);
        await confirmDelete(tester);
        // A thrown timeout first asks whether the network is up (3 s at most).
        await tester.pump(const Duration(seconds: 4));
        await tester.pump();

        expect(find.text(_notDeleted), findsOneWidget);
        expect(signedIn(), isTrue);
        expect(notificationHandler.fcmToken, 'device-token');
        expect(find.byType(AccountWidget), findsOneWidget);

        await tester.pump(const Duration(seconds: 4));
        await tester.pump(const Duration(milliseconds: 500));
        expect(find.text(_notDeleted), findsNothing);

        await tapDelete(tester);
        expect(find.text('Delete Account?'), findsOneWidget);
        await tester.tap(find.text('Cancel'));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
      });

      expect(deletesSent(api), 1);
    });
  }

  testWidgets('a slow answer shows the row busy, and a second tap sends nothing', (tester) async {
    final answer = Completer<Object?>();
    final api = FakeVicoaApi()..responses[_delete] = answer.future;
    await api.run(() async {
      await openAccount(tester);
      await confirmDelete(tester);
      await tester.pump(const Duration(seconds: 20));

      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(signedIn(), isTrue);

      await tapDelete(tester);
      expect(find.text('Delete Account?'), findsNothing);
      expect(deletesSent(api), 1);

      answer.complete({'message': 'User account successfully deleted'});
      await pumpUntil(tester, find.text('signed out home'));
    });

    expect(deletesSent(api), 1);
    expect(find.text('signed out home'), findsOneWidget);
    expect(signedIn(), isFalse);
  });

  for (final deleted in [true, false]) {
    testWidgets('leaving the page during the wait: ${deleted ? 'still signs out' : 'still says it was not deleted'}', (tester) async {
      final answer = Completer<Object?>();
      final api = FakeVicoaApi()..responses[_delete] = answer.future;
      await api.run(() async {
        await openAccount(tester);
        await confirmDelete(tester);
        await tester.binding.handlePopRoute();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
        expect(find.byType(AccountWidget), findsNothing);
        expect(find.text('profile'), findsOneWidget);

        if (deleted) {
          answer.complete({'message': 'User account successfully deleted'});
          await pumpUntil(tester, find.text('signed out home'));
          expect(find.text('signed out home'), findsOneWidget);
          expect(signedIn(), isFalse);
        } else {
          answer.completeError(Exception('connection reset'));
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 500));
          expect(find.text(_notDeleted), findsOneWidget);
          expect(find.text('profile'), findsOneWidget);
          expect(signedIn(), isTrue);
          await tester.pump(const Duration(seconds: 4));
        }
      });

      expect(deletesSent(api), 1);
    });
  }

  testWidgets('coming back to Account during the wait finds the row busy', (tester) async {
    final answer = Completer<Object?>();
    final api = FakeVicoaApi()..responses[_delete] = answer.future;
    await api.run(() async {
      final router = await openAccount(tester);
      await confirmDelete(tester);
      await tester.binding.handlePopRoute();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      unawaited(router.push(AccountWidget.routePath));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      await tapDelete(tester);
      expect(find.text('Delete Account?'), findsNothing);

      answer.complete({'message': 'User account successfully deleted'});
      await pumpUntil(tester, find.text('signed out home'));
    });

    expect(deletesSent(api), 1);
    expect(find.text('signed out home'), findsOneWidget);
  });

  testWidgets('dismissing the confirm dialog does nothing', (tester) async {
    final api = FakeVicoaApi()..responses[_delete] = {'message': 'User account successfully deleted'};
    await api.run(() async {
      await openAccount(tester);
      await tapDelete(tester);
      await tester.tapAt(const Offset(4, 4));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
    });

    expect(find.text('Delete Account?'), findsNothing);
    expect(deletesSent(api), 0);
    expect(signedIn(), isTrue);
    expect(find.byType(AccountWidget), findsOneWidget);
  });

  testWidgets('the delete waits past the server\'s 300 s, while other calls keep 45 s', (tester) async {
    final api = FakeVicoaApi()
      ..responses[_delete] = Completer<Object?>().future
      ..responses['/api/v1/slow'] = Completer<Object?>().future;
    Object? deleted = 'pending';
    Object? other = 'pending';
    await api.run(() async {
      unawaited(actions.apiDeleteUser().then((value) => deleted = value));
      unawaited(actions.vicoaApiRequest('get', '/api/v1/slow', null).then((_) => other = 'answered', onError: (Object e) => other = e));

      await tester.pump(const Duration(seconds: 50));
      expect(other, isA<Exception>());
      expect(deleted, 'pending');

      await tester.pump(const Duration(seconds: 250));
      expect(deleted, 'pending');

      // Past 330 s it gives up, after the 3 s network check.
      await tester.pump(const Duration(seconds: 31));
      await tester.pump(const Duration(seconds: 4));
    });

    expect(deleted, isFalse);
  });
}
