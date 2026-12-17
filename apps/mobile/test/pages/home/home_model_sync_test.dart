import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/actions/ws_client.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/pages/home/home_model.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../../support/fake_vicoa_api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(signInForTests);
  tearDown(SessionLiveness.instance.reset);

  test('heartbeats are judged at the current time only once the machines are refetched too', () async {
    final machines = Completer<Object>();
    final api = FakeVicoaApi()
      ..responses.addAll({
        '/api/v1/agent-instances': {'items': [], 'total': 0},
        '/api/v1/projects': [],
        '/api/v1/machines': machines.future,
      });
    SessionLiveness.instance
      ..reset()
      ..socketUp();

    await api.run(() async {
      final model = HomeModel();
      final load = model.loadAgents(forceRefresh: true);
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(api.getsOf('/api/v1/agent-instances'), greaterThan(0));
      expect(SessionLiveness.instance.isCurrent, isFalse);

      machines.complete({
        'machines': [
          {'machine_id': 'alpha', 'last_heartbeat_at': DateTime.now().toUtc().toIso8601String()},
        ],
      });
      await load;
      expect(model.machines, hasLength(1));
      expect(SessionLiveness.instance.isCurrent, isTrue);
    });
  });

  testWidgets('the 60-second refetch without a socket skips the background', (tester) async {
    final api = FakeVicoaApi();
    VicoaWsClient.instance.openSocket = (url, protocols) => WebSocketChannel.connect(Uri.parse('ws://127.0.0.1:9'));
    void enter(List<AppLifecycleState> states) => states.forEach(tester.binding.handleAppLifecycleStateChanged);
    Future<int> fetchesInAMinute() async {
      final before = api.getsOf('/api/v1/machines');
      await tester.pump(const Duration(seconds: 61));
      return api.getsOf('/api/v1/machines') - before;
    }

    await api.run(() async {
      await tester.pumpWidget(const SizedBox());
      final model = HomeModel()..initState(tester.element(find.byType(SizedBox)));
      enter([AppLifecycleState.resumed]);
      expect(await fetchesInAMinute(), greaterThan(0));
      enter([AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]);
      expect(await fetchesInAMinute(), 0);

      enter([AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]);
      model.dispose();
      await tester.pump(const Duration(minutes: 2));
    });
  });
}
