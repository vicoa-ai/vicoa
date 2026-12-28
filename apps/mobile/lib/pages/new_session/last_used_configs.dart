import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '/backend/agent_catalog.dart';

/// Where New Session keeps its last selection, each agent's config included.
const String kNewSessionSelectionKey = 'vicoa:last-remote-session-selection-v2';

/// The `perAgent` part of the stored selection, as stored: not checked against
/// any list, since only a machine's own can tell what it doesn't have.
Map<String, SessionConfig> configsPerAgent(Object? raw) => {
      if (raw is Map)
        for (final MapEntry(:key, :value) in raw.entries)
          if (value is Map) '$key': SessionConfig.fromJson({...Map<String, dynamic>.from(value), 'agent': '$key'}),
    };

/// What each agent last started a session with on this device.
Future<Map<String, SessionConfig>> readLastUsedConfigs() async {
  try {
    final stored = (await SharedPreferences.getInstance()).getString(kNewSessionSelectionKey);
    final decoded = stored == null ? null : json.decode(stored);
    return configsPerAgent(decoded is Map ? decoded['perAgent'] : null);
  } on FormatException catch (e) {
    debugPrint('readLastUsedConfigs: $e');
    return const {};
  }
}
