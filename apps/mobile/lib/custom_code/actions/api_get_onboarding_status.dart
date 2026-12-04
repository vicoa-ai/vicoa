// Automatic FlutterFlow imports
import 'index.dart';
import 'package:flutter/material.dart';
// Begin custom action code
// DO NOT REMOVE OR MODIFY THE CODE ABOVE!

/// The facts the home "Get started" checklist reads from `GET /api/v1/onboarding`.
/// Each is a per-account existence check on the server, so it is scoped to the
/// account (right for a new user on a used device) and never inflated by the
/// local welcome-demo sample chat, whose messages never reach the server.
class OnboardingStatus {
  const OnboardingStatus({required this.machineConnected, required this.messageSent});

  /// The account has registered a machine.
  final bool machineConnected;

  /// A user-sent message exists in one of the account's sessions.
  final bool messageSent;

  /// Null unless [json] carries both facts as booleans, so a caller can tell
  /// "unknown" (old server, odd payload) from "not done".
  static OnboardingStatus? fromJson(Object? json) {
    if (json is! Map) return null;
    final machine = json['machine_connected'];
    final message = json['message_sent'];
    if (machine is! bool || message is! bool) return null;
    return OnboardingStatus(machineConnected: machine, messageSent: message);
  }
}

/// Fetches the signed-in user's [OnboardingStatus]. The server answers with
/// cheap existence checks, unlike the all-time `total_user_messages` count on
/// `/activity` that this replaced, which timed out on large accounts. Returns
/// null when the answer isn't usable; auth and network errors are rethrown.
Future<OnboardingStatus?> apiGetOnboardingStatus() async {
  try {
    final result = await vicoaApiRequest('get', '/api/v1/onboarding', null);
    return OnboardingStatus.fromJson(result);
  } on AuthenticationException {
    rethrow; // Let caller handle auth errors
  } on NetworkException {
    rethrow; // Let caller handle network errors
  } catch (e) {
    debugPrint('Error fetching onboarding status: $e');
    return null;
  }
}
