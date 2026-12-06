// Automatic FlutterFlow imports
import 'dart:io' show Platform;
import 'package:flutter/foundation.dart';
// Begin custom action code
// DO NOT REMOVE OR MODIFY THE CODE ABOVE!

// Which backend the app talks to.
//
// Release builds always use production. Debug builds use production too,
// unless the build passes another backend as compile-time defines:
//
//   --dart-define=VICOA_API_URL=http://localhost:8000
//   --dart-define=VICOA_WS_URL=ws://localhost:8080/ws
//
// `./run.sh` passes those two for a local dev stack (`DEBUG_BACKEND=prod
// ./run.sh` passes none). On an Android emulator, `localhost` and `127.0.0.1`
// become `10.0.2.2`, the emulator's route to the host machine.

const String _prodApiUrl = 'https://api.vicoa.ai';

/// The `/ws` endpoint lives on the agent-facing `server` process under the
/// canonical hostname `agents.vicoa.ai`, a different host than the REST base.
const String _prodWsUrl = 'wss://agents.vicoa.ai/ws';

const String _apiUrlDefine = String.fromEnvironment('VICOA_API_URL');
const String _wsUrlDefine = String.fromEnvironment('VICOA_WS_URL');

/// Returns the base URL for the Vicoa backend REST API.
String getVicoaApiBaseUrl() => resolveVicoaUrl(
      define: _apiUrlDefine,
      production: _prodApiUrl,
      isDebug: kDebugMode,
      isAndroid: !kIsWeb && Platform.isAndroid,
    );

/// Returns the `/ws` WebSocket endpoint URL.
String getVicoaWsUrl() => resolveVicoaUrl(
      define: _wsUrlDefine,
      production: _prodWsUrl,
      isDebug: kDebugMode,
      isAndroid: !kIsWeb && Platform.isAndroid,
    );

/// The URL a build uses: [define] in a debug build that passed one,
/// otherwise [production].
@visibleForTesting
String resolveVicoaUrl({
  required String define,
  required String production,
  required bool isDebug,
  required bool isAndroid,
}) {
  if (!isDebug || define.isEmpty) return production;
  if (!isAndroid) return define;
  final uri = Uri.parse(define);
  if (uri.host == 'localhost' || uri.host == '127.0.0.1') {
    return uri.replace(host: '10.0.2.2').toString();
  }
  return define;
}
