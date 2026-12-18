// Automatic FlutterFlow imports
import 'index.dart';
import 'package:flutter/material.dart';
// Begin custom action code
// DO NOT REMOVE OR MODIFY THE CODE ABOVE!

/// A failure reads as null unless [throwOnError] is set; the chat page sets it
/// to learn that a session no longer exists (404).
Future<dynamic> apiGetInstanceById(String instanceId, {bool throwOnError = false, int? messageLimit}) async {
  try {
    final query = messageLimit == null ? '' : '?message_limit=$messageLimit';
    final result = await vicoaApiRequest('get', '/api/v1/agent-instances/$instanceId$query', null);
    
    if (result is Map) {
      return result;
    }
    
    return null;
  } catch (e) {
    debugPrint('Error getting instance by ID: $e');
    if (throwOnError) rethrow;
    return null;
  }
}