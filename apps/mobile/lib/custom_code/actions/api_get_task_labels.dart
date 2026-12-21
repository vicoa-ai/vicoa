import 'package:flutter/foundation.dart';

import 'index.dart';

/// GET /api/v1/task-labels — the user's labels ({id, name, #rrggbb color}).
/// Used read-only on mobile to populate the label picker in the task editor
/// (a task already carries its own embedded label objects for display).
/// Returns null on failure.
Future<List<dynamic>?> apiGetTaskLabels() async {
  try {
    final result = await vicoaApiRequest('get', '/api/v1/task-labels', null);
    return result is List ? result : null;
  } catch (e) {
    debugPrint('Error getting task labels: $e');
    return null;
  }
}
