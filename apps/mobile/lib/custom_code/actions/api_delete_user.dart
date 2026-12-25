// Automatic FlutterFlow imports
import '/backend/schema/structs/index.dart';
import '/backend/supabase/supabase.dart';
import '/actions/actions.dart' as action_blocks;
import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_util.dart';
import 'index.dart'; // Imports other custom actions
import '/flutter_flow/custom_functions.dart'; // Imports custom functions
import 'package:flutter/material.dart';
// Begin custom action code
// DO NOT REMOVE OR MODIFY THE CODE ABOVE!

/// Past the server's 300 s bound on the delete transaction
/// (`ACCOUNT_DELETE_STATEMENT_TIMEOUT_MS`), so its own answer arrives first.
const accountDeleteTimeout = Duration(seconds: 330);

final ValueNotifier<bool> accountDeleteInFlight = ValueNotifier(false);

Future<bool>? _pendingDelete;

/// True on any 2xx, including the 200 whose body says 207: the data is gone,
/// only the identity provider's copy failed.
Future<bool> apiDeleteUser() => _pendingDelete ??= _deleteUser();

Future<bool> _deleteUser() async {
  accountDeleteInFlight.value = true;
  try {
    await vicoaApiRequest('delete', '/api/v1/auth/me', null,
        timeout: accountDeleteTimeout);
    return true;
  } catch (e) {
    debugPrint('Failed to delete user via API: $e');
    return false;
  } finally {
    _pendingDelete = null;
    accountDeleteInFlight.value = false;
  }
}
