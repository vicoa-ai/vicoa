import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/actions/api_get_onboarding_status.dart';

/// The getting-started checklist stays hidden until the server's answer is
/// known, so a payload it can't read must come back as "unknown" (null), never
/// as "nothing done" — that would draw an unchecked card for an account that
/// finished onboarding long ago.
void main() {
  test('reads the two facts the checklist uses', () {
    final status = OnboardingStatus.fromJson({
      'machine_connected': true,
      'agent_connected': true,
      'message_sent': false,
      'task_created': false,
      'automation_created': false,
    });

    expect(status, isNotNull);
    expect(status!.machineConnected, isTrue);
    expect(status.messageSent, isFalse);
  });

  test('an unusable payload is unknown, not "nothing done"', () {
    expect(OnboardingStatus.fromJson(null), isNull);
    expect(OnboardingStatus.fromJson(<String, dynamic>{}), isNull);
    expect(OnboardingStatus.fromJson('not a map'), isNull);
    // A server from before machine_connected existed.
    expect(OnboardingStatus.fromJson({'agent_connected': true, 'message_sent': true}), isNull);
    expect(OnboardingStatus.fromJson({'machine_connected': 1, 'message_sent': 0}), isNull);
  });
}
