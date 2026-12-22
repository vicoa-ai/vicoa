import 'package:flutter_test/flutter_test.dart';
import 'package:share_plus_platform_interface/share_plus_platform_interface.dart';
import 'package:url_launcher_platform_interface/link.dart';
import 'package:url_launcher_platform_interface/url_launcher_platform_interface.dart';
import 'package:vicoa/backend/posthog/posthog_analytics.dart';

/// Every string an onboarding event may carry as a property value. Anything
/// else (an email, a path, a machine name, typed text) fails [expectOnlyFixedValues].
const kFixedEventValues = {'connect', 'session', 'message', 'new_session', 'start_session'};

/// Records what [posthogCapture] sends, in place of PostHog, from [start] to
/// [stop]. Each [start] is a new app launch.
class PostHogRecorder {
  final List<(String, Map<String, Object>)> events = [];

  List<String> get names => [for (final (name, _) in events) name];

  int count(String name) => names.where((n) => n == name).length;

  Map<String, Object> only(String name) {
    final found = [for (final (n, props) in events) if (n == name) props];
    expect(found, hasLength(1), reason: '$name in $names');
    return found.single;
  }

  void start() {
    events.clear();
    debugResetPostHogLaunch();
    debugPostHogCaptureSink = (name, properties) async => events.add((name, {...?properties}));
  }

  void stop() => debugPostHogCaptureSink = null;

  void expectOnlyFixedValues() {
    for (final (name, props) in events) {
      for (final MapEntry(:key, :value) in props.entries) {
        final fixed = value is int || value is bool || (value is String && kFixedEventValues.contains(value));
        expect(fixed, isTrue, reason: '$name.$key = $value is not a count, a flag or a fixed value');
      }
    }
  }
}

class FakeUrlLauncher extends UrlLauncherPlatform {
  final List<String> launched = [];

  @override
  LinkDelegate? get linkDelegate => null;

  @override
  Future<bool> canLaunch(String url) async => true;

  @override
  Future<bool> launchUrl(String url, LaunchOptions options) async {
    launched.add(url);
    return true;
  }
}

class FakeShare extends SharePlatform {
  final List<String?> shared = [];

  @override
  Future<ShareResult> share(ShareParams params) async {
    shared.add(params.text);
    return const ShareResult('done', ShareResultStatus.success);
  }
}
