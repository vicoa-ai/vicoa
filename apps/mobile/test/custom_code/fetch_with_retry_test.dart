import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/fetch_with_retry.dart';

class _NotFound implements Exception {}

void main() {
  group('fetchWithRetry', () {
    const noWait = Duration.zero;

    test('returns the first success without retrying', () async {
      var calls = 0;
      final result = await fetchWithRetry(() async {
        calls++;
        return 'ok';
      }, backoff: noWait);
      expect(result, 'ok');
      expect(calls, 1);
    });

    test('retries a transient failure and returns the later success', () async {
      var calls = 0;
      final result = await fetchWithRetry(() async {
        calls++;
        if (calls < 3) throw Exception('token not ready');
        return 'ok';
      }, backoff: noWait);
      expect(result, 'ok');
      expect(calls, 3);
    });

    test('rethrows the last failure once every attempt fails', () async {
      var calls = 0;
      await expectLater(
        fetchWithRetry<String>(() async {
          calls++;
          throw StateError('down $calls');
        }, attempts: 3, backoff: noWait),
        throwsA(isA<StateError>().having((e) => e.message, 'message', 'down 3')),
      );
      expect(calls, 3);
    });

    test('a final error is rethrown at once', () async {
      var calls = 0;
      await expectLater(
        fetchWithRetry<String>(() async {
          calls++;
          throw _NotFound();
        }, backoff: noWait, isFinal: (e) => e is _NotFound),
        throwsA(isA<_NotFound>()),
      );
      expect(calls, 1);
    });
  });
}
