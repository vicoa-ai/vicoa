import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:vicoa/custom_code/utils/store_update.dart';

Map<String, Object?> _lookup({String version = '1.8.4', String minimumOsVersion = '15.0'}) => {
      'resultCount': 1,
      'results': [
        {'version': version, 'minimumOsVersion': minimumOsVersion, 'trackViewUrl': 'https://apps.apple.com/us/app/vicoa/id6751626168?uo=4', 'bundleId': 'app.vicoa'},
      ],
    };

void main() {
  group('isNewerVersion', () {
    test('compares each part numerically', () {
      expect(isNewerVersion('1.8.3', '1.8.4'), isTrue);
      expect(isNewerVersion('1.8.3', '1.10.0'), isTrue);
      expect(isNewerVersion('1.9.0', '1.8.9'), isFalse);
      expect(isNewerVersion('1.8.3', '1.8.3'), isFalse);
    });

    test('treats a missing part as 0', () {
      expect(isNewerVersion('1.8', '1.8.1'), isTrue);
      expect(isNewerVersion('1.8.0', '1.8'), isFalse);
      expect(isNewerVersion('18.1', '15.0.0'), isFalse);
    });

    test('ignores a build suffix and stray text', () {
      expect(isNewerVersion('1.8.3+2', '1.8.3'), isFalse);
      expect(isNewerVersion('1.8.3', '1.8.4-beta'), isTrue);
      expect(isNewerVersion('', '1.0.0'), isTrue);
    });
  });

  group('appStoreUpdateFromLookup', () {
    test('returns the live release when it is newer', () {
      final update = appStoreUpdateFromLookup(_lookup(), installedVersion: '1.8.3', osVersion: '18.1');
      expect(update?.version, '1.8.4');
      expect(update?.storeUrl.host, 'apps.apple.com');
      expect(update?.notifiedKey, '1.8.4');
    });

    test('returns null when the installed copy is current or ahead', () {
      expect(appStoreUpdateFromLookup(_lookup(version: '1.8.3'), installedVersion: '1.8.3', osVersion: '18.1'), isNull);
      expect(appStoreUpdateFromLookup(_lookup(version: '1.8.2'), installedVersion: '1.8.3', osVersion: '18.1'), isNull);
    });

    test('returns null when the release needs a newer iOS than the device has', () {
      expect(appStoreUpdateFromLookup(_lookup(minimumOsVersion: '17.0'), installedVersion: '1.8.3', osVersion: '16.7.10'), isNull);
      expect(appStoreUpdateFromLookup(_lookup(minimumOsVersion: '17.0'), installedVersion: '1.8.3', osVersion: '17.0'), isNotNull);
    });

    test('returns null for an empty or unexpected response', () {
      expect(appStoreUpdateFromLookup({'resultCount': 0, 'results': []}, installedVersion: '1.8.3', osVersion: '18.1'), isNull);
      expect(appStoreUpdateFromLookup({'results': [{'version': 4}]}, installedVersion: '1.8.3', osVersion: '18.1'), isNull);
      expect(appStoreUpdateFromLookup('nope', installedVersion: '1.8.3', osVersion: '18.1'), isNull);
    });
  });

  group('lookupAppStoreUpdate', () {
    test('asks the App Store about this bundle id', () async {
      Uri? asked;
      final client = MockClient((request) async {
        asked = request.url;
        return http.Response(jsonEncode(_lookup()), 200);
      });
      final update = await lookupAppStoreUpdate(bundleId: 'app.vicoa', installedVersion: '1.8.3', osVersion: '18.1', client: client);
      expect(update?.version, '1.8.4');
      expect(asked?.host, 'itunes.apple.com');
      expect(asked?.path, '/lookup');
      expect(asked?.queryParameters['bundleId'], 'app.vicoa');
    });

    test('returns null when the App Store errors or the network fails', () async {
      final failing = MockClient((_) async => http.Response('oops', 503));
      expect(await lookupAppStoreUpdate(bundleId: 'app.vicoa', installedVersion: '1.8.3', osVersion: '18.1', client: failing), isNull);
      final offline = MockClient((_) async => throw http.ClientException('offline'));
      expect(await lookupAppStoreUpdate(bundleId: 'app.vicoa', installedVersion: '1.8.3', osVersion: '18.1', client: offline), isNull);
      final garbled = MockClient((_) async => http.Response('<html>', 200));
      expect(await lookupAppStoreUpdate(bundleId: 'app.vicoa', installedVersion: '1.8.3', osVersion: '18.1', client: garbled), isNull);
    });
  });

  test('a Play update is remembered by its version code', () {
    expect(PlayStoreUpdate(versionCode: 47, packageName: 'ai.vicoa', immediateUpdateAllowed: true).notifiedKey, 'android-47');
  });
}
