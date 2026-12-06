import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/actions/vicoa_api_config.dart';

void main() {
  const prodApi = 'https://api.vicoa.ai';
  const prodWs = 'wss://agents.vicoa.ai/ws';

  group('resolveVicoaUrl', () {
    test('a debug build with no define uses production', () {
      expect(
        resolveVicoaUrl(
            define: '', production: prodApi, isDebug: true, isAndroid: false),
        prodApi,
      );
    });

    test('a release build ignores the define', () {
      expect(
        resolveVicoaUrl(
            define: 'http://localhost:8000',
            production: prodApi,
            isDebug: false,
            isAndroid: false),
        prodApi,
      );
      expect(
        resolveVicoaUrl(
            define: 'ws://localhost:8080/ws',
            production: prodWs,
            isDebug: false,
            isAndroid: true),
        prodWs,
      );
    });

    test('a debug build uses the define as given', () {
      expect(
        resolveVicoaUrl(
            define: 'http://localhost:8000',
            production: prodApi,
            isDebug: true,
            isAndroid: false),
        'http://localhost:8000',
      );
      expect(
        resolveVicoaUrl(
            define: 'https://preview.example.com',
            production: prodApi,
            isDebug: true,
            isAndroid: true),
        'https://preview.example.com',
      );
    });

    test('on Android, a loopback host becomes the emulator route', () {
      expect(
        resolveVicoaUrl(
            define: 'http://localhost:8000',
            production: prodApi,
            isDebug: true,
            isAndroid: true),
        'http://10.0.2.2:8000',
      );
      expect(
        resolveVicoaUrl(
            define: 'ws://127.0.0.1:8080/ws',
            production: prodWs,
            isDebug: true,
            isAndroid: true),
        'ws://10.0.2.2:8080/ws',
      );
    });
  });
}
