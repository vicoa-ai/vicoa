import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/actions/ws_client.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../support/fake_vicoa_api.dart';

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(signInForTests);

  void enter(List<AppLifecycleState> states) => states.forEach(binding.handleAppLifecycleStateChanged);

  test('a call made in the background waits for the app to come back instead of opening the socket', () async {
    var opened = 0;
    final client = VicoaWsClient.instance
      ..openSocket = (url, protocols) {
        opened += 1;
        return WebSocketChannel.connect(Uri.parse('ws://127.0.0.1:9'));
      };
    client.retain();
    addTearDown(client.release);
    await pumpEventQueue();
    expect(opened, 1);

    enter([AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]);
    final call = expectLater(client.callRpc('alpha', 'any', const {}), throwsA(isA<RpcException>()));
    await pumpEventQueue();
    expect(opened, 1);

    enter([AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]);
    await pumpEventQueue();
    expect(opened, 2);
    await call;
  });
}
