import 'index.dart';

/// PUT /api/v1/projects/{id}/directories — link [projectId] to [localPath] on
/// [machineId] (an upsert on that machine), which also files the sessions that
/// already ran in that folder under the project. Returns the project as the
/// server now has it. Throws on failure, so the caller can say why
/// ([apiRefusalReason]).
Future<Map<String, dynamic>> apiSetProjectDirectory(
  String projectId,
  String machineId,
  String localPath,
) async {
  final result = await vicoaApiRequest(
    'put',
    '/api/v1/projects/$projectId/directories',
    {'machine_id': machineId, 'local_path': localPath},
  );
  if (result is Map) return Map<String, dynamic>.from(result);
  throw ApiException('Unexpected response', 500, details: result);
}

/// The server's own reason for refusing a request (a 4xx `detail`, e.g.
/// "Project not found"), or null for anything else — a network failure or a
/// server error says nothing the user can act on.
String? apiRefusalReason(Object error) {
  if (error is! ApiException) return null;
  if (error.statusCode < 400 || error.statusCode >= 500) return null;
  final details = error.details;
  final detail = details is Map ? details['detail'] : null;
  return detail is String && detail.trim().isNotEmpty ? detail.trim() : null;
}
