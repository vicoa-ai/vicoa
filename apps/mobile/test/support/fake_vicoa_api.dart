// The Firebase plugins bring their platform interfaces along; only this fake
// uses them directly.
// ignore_for_file: depend_on_referenced_packages

import 'dart:convert';

import 'package:firebase_analytics_platform_interface/firebase_analytics_platform_interface.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_core_platform_interface/test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/flutter_flow/debug_util.dart';

/// Answers from [responses]: `'/path'` for a GET, `'POST /path'` for other
/// methods, to a JSON body or a Future of one (a late answer), or to a function
/// of the request's JSON body that returns one. Anything else is a 404.
class FakeVicoaApi {
  final Map<String, Object?> responses = {};

  /// Keys of [responses] that fail instead: an int answers with that status,
  /// anything else is thrown.
  final Map<String, Object> failures = {};
  final List<String> gets = [];

  /// Every request, keyed as in [responses].
  final List<String> requests = [];

  /// The JSON body of every request that had one, keyed as in [responses].
  final Map<String, List<Object?>> bodies = {};

  int getsOf(String path) => gets.where((p) => p == path).length;

  Future<void> run(Future<void> Function() body) => http.runWithClient(body, () => MockClient(_answer));

  Future<http.Response> _answer(http.Request request) async {
    final path = request.url.path;
    if (request.method == 'GET') gets.add(path);
    final key = request.method == 'GET' ? path : '${request.method} $path';
    requests.add(key);
    final body = request.body.isEmpty ? null : jsonDecode(request.body);
    if (body != null) (bodies[key] ??= []).add(body);
    final failure = failures[key];
    if (failure is int) return http.Response('{"detail": "Failed"}', failure);
    if (failure != null) throw failure;
    final found = responses.containsKey(key);
    var answer = found ? responses[key] : {'detail': 'Not found'};
    if (answer is Object? Function(Object?)) answer = answer(body);
    return http.Response.bytes(
      utf8.encode(jsonEncode(await Future.value(answer))),
      found ? 200 : 404,
    );
  }
}

class _SilentAnalytics extends FirebaseAnalyticsPlatform {
  @override
  FirebaseAnalyticsPlatform delegateFor({required FirebaseApp app, Map<String, dynamic>? webOptions}) => this;

  @override
  Future<void> logEvent({required String name, Map<String, Object?>? parameters, AnalyticsCallOptions? callOptions}) async {}
}

String _jwt(Map<String, Object> claims) {
  String part(Object json) => base64Url.encode(utf8.encode(jsonEncode(json))).replaceAll('=', '');
  return '${part({'alg': 'none'})}.${part(claims)}.${part('signature')}';
}

/// Once per test file, from `setUpAll`: Supabase asserts when initialized twice.
Future<void> signInForTests() async {
  kEnableDebugLogging = false;
  SharedPreferences.setMockInitialValues({});
  await FFAppState().initializePersistedState();

  setupFirebaseCoreMocks();
  await Firebase.initializeApp();
  FirebaseAnalyticsPlatform.instance = _SilentAnalytics();

  await Supabase.initialize(
    url: 'http://127.0.0.1:9',
    anonKey: 'test',
    debug: false,
    authOptions: const FlutterAuthClientOptions(
      localStorage: EmptyLocalStorage(),
      detectSessionInUri: false,
      autoRefreshToken: false,
    ),
  );
  await restoreTestSession();
}

Future<void> restoreTestSession() async {
  await Supabase.instance.client.auth.recoverSession(jsonEncode({
    'access_token': _jwt({'sub': 'ada', 'exp': 4102444800}),
    'token_type': 'bearer',
    'expires_in': 3600,
    'refresh_token': 'refresh',
    'user': {'id': 'ada', 'aud': 'authenticated', 'created_at': '2026-01-01T00:00:00Z', 'app_metadata': {}, 'user_metadata': {}},
  }));
}
