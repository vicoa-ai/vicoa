import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:in_app_update/in_app_update.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';

sealed class StoreUpdate {
  String get notifiedKey;
}

class AppStoreUpdate extends StoreUpdate {
  AppStoreUpdate({required this.version, required this.storeUrl});

  final String version;
  final Uri storeUrl;

  @override
  String get notifiedKey => version;
}

class PlayStoreUpdate extends StoreUpdate {
  PlayStoreUpdate({required this.versionCode, required this.packageName, required this.immediateUpdateAllowed});

  final int? versionCode;
  final String packageName;
  final bool immediateUpdateAllowed;

  @override
  String get notifiedKey => 'android-${versionCode ?? 'unknown'}';
}

bool isNewerVersion(String installed, String candidate) {
  final current = _versionParts(installed);
  final other = _versionParts(candidate);
  for (var i = 0; i < max(current.length, other.length); i++) {
    final a = i < current.length ? current[i] : 0;
    final b = i < other.length ? other[i] : 0;
    if (a != b) return b > a;
  }
  return false;
}

List<int> _versionParts(String version) => version.split('+').first.split('.').map((part) => int.tryParse(RegExp(r'^\d+').stringMatch(part.trim()) ?? '') ?? 0).toList();

AppStoreUpdate? appStoreUpdateFromLookup(Object? body, {required String installedVersion, required String osVersion}) {
  if (body case {'results': [{'version': String version, 'trackViewUrl': String url} && final Map<dynamic, dynamic> result, ...]}) {
    if (!isNewerVersion(installedVersion, version)) return null;
    final minimumOs = result['minimumOsVersion'];
    if (minimumOs is String && isNewerVersion(osVersion, minimumOs)) return null;
    final storeUrl = Uri.tryParse(url);
    if (storeUrl == null) return null;
    return AppStoreUpdate(version: version, storeUrl: storeUrl);
  }
  return null;
}

Future<AppStoreUpdate?> lookupAppStoreUpdate({required String bundleId, required String installedVersion, required String osVersion, http.Client? client}) async {
  final uri = Uri.https('itunes.apple.com', '/lookup', {
    'bundleId': bundleId,
    // Apple's CDN caches lookups for hours; a unique parameter asks for a fresh answer.
    '_cb': DateTime.now().millisecondsSinceEpoch.toString(),
  });
  final httpClient = client ?? http.Client();
  try {
    final response = await httpClient.get(uri).timeout(const Duration(seconds: 10));
    if (response.statusCode != 200) {
      debugPrint('App Store lookup returned ${response.statusCode}');
      return null;
    }
    return appStoreUpdateFromLookup(jsonDecode(response.body), installedVersion: installedVersion, osVersion: osVersion);
  } on http.ClientException catch (e) {
    debugPrint('App Store lookup failed: $e');
  } on IOException catch (e) {
    debugPrint('App Store lookup failed: $e');
  } on TimeoutException catch (e) {
    debugPrint('App Store lookup timed out: $e');
  } on FormatException catch (e) {
    debugPrint('App Store lookup was not JSON: $e');
  } finally {
    if (client == null) httpClient.close();
  }
  return null;
}

/// Returns null when there is no newer build or the store can't be reached.
Future<StoreUpdate?> findStoreUpdate() async {
  if (Platform.isIOS) {
    final package = await PackageInfo.fromPlatform();
    final device = await DeviceInfoPlugin().iosInfo;
    return lookupAppStoreUpdate(bundleId: package.packageName, installedVersion: package.version, osVersion: device.systemVersion);
  }
  if (Platform.isAndroid) {
    try {
      final info = await InAppUpdate.checkForUpdate();
      if (info.updateAvailability != UpdateAvailability.updateAvailable) return null;
      return PlayStoreUpdate(versionCode: info.availableVersionCode, packageName: info.packageName, immediateUpdateAllowed: info.immediateUpdateAllowed);
    } on PlatformException catch (e) {
      // Play answers only for a copy installed from Play; a debug or sideloaded build lands here.
      debugPrint('Play update check unavailable: $e');
    }
  }
  return null;
}

Future<void> installStoreUpdate(StoreUpdate update) async {
  switch (update) {
    case AppStoreUpdate(:final storeUrl):
      await launchUrl(storeUrl, mode: LaunchMode.externalApplication);
    case PlayStoreUpdate(:final packageName, :final immediateUpdateAllowed):
      if (immediateUpdateAllowed) {
        try {
          final result = await InAppUpdate.performImmediateUpdate();
          if (result != AppUpdateResult.inAppUpdateFailed) return;
        } on PlatformException catch (e) {
          debugPrint('Play in-app update failed: $e');
        }
      }
      await launchUrl(Uri.https('play.google.com', '/store/apps/details', {'id': packageName}), mode: LaunchMode.externalApplication);
  }
}
