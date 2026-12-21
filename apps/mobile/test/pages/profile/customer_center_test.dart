// Superwall exports no fake, so its native channel is answered here.
// ignore_for_file: implementation_imports

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:superwallkit_flutter/src/generated/superwallhost.g.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/l10n/app_localizations.dart';
import 'package:vicoa/profile/profile/profile_widget.dart';

import '../../support/fake_vicoa_api.dart';

void main() {
  setUpAll(signInForTests);

  testWidgets('a subscriber can cancel and reach support from Subscription', (tester) async {
    void answer(String method, Object? Function(List<Object?> arguments) reply) {
      const codec = PSuperwallHostApi.pigeonChannelCodec;
      final channel = 'dev.flutter.pigeon.superwallkit_flutter.PSuperwallHostApi.$method';
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMessageHandler(
        channel,
        (message) async => codec.encodeMessage([reply(codec.decodeMessage(message) as List<Object?>? ?? [])]),
      );
      addTearDown(() => messenger.setMockMessageHandler(channel, null));
    }

    final presented = <Object?>[];
    answer('getSubscriptionStatus', (_) => PActive(entitlements: []));
    answer('presentCustomerCenter', (arguments) {
      presented.add(arguments.first);
      return null;
    });

    tester.view.physicalSize = const Size(2400, 6000);
    addTearDown(tester.view.reset);
    FFAppState().updateUserStruct((user) => user
      ..superWallUserId = r'$SuperwallAlias:ada'
      ..subscriptionStatus = 'active');

    await FakeVicoaApi().run(() async {
      await tester.pumpWidget(ChangeNotifierProvider.value(
        value: FFAppState(),
        child: const MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: ProfileWidget(),
        ),
      ));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Subscription'));
      await tester.pumpAndSettle();
    });

    final configuration = presented.single! as PCustomerCenterConfiguration;
    expect(configuration.support.email, 'hi@vicoa.ai');
    expect(configuration.showsAccountDetails, isFalse);
    expect(
      configuration.managementScreen.paths.map((path) => path.type),
      containsAll([isA<PCustomerCenterManageSubscriptionPathType>(), isA<PCustomerCenterContactSupportPathType>()]),
    );
    expect(configuration.noPurchasesScreen.paths.single.type, isA<PCustomerCenterRestorePathType>());
  });
}
