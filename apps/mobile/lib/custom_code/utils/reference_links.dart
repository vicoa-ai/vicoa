/// A port of `parseReferenceHref` in the web's
/// `apps/web/lib/reference-links.ts`: both must accept the same links.
library;

enum ReferenceKind { task, session, automation }

typedef ReferenceTarget = ({ReferenceKind kind, String id});

const String _uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

final Map<ReferenceKind, RegExp> _appLinks = {
  ReferenceKind.task: RegExp('^/dashboard/tasks/($_uuid)\$', caseSensitive: false),
  ReferenceKind.session: RegExp('^/dashboard/sessions/($_uuid)\$', caseSensitive: false),
  ReferenceKind.automation: RegExp('^/dashboard/automation\\?automation=($_uuid)\$', caseSensitive: false),
};

/// What an in-app link points at, or null for any other [href].
ReferenceTarget? parseReferenceHref(String href) {
  for (final MapEntry(key: kind, value: pattern) in _appLinks.entries) {
    final id = pattern.firstMatch(href)?.group(1);
    if (id != null) return (kind: kind, id: id.toLowerCase());
  }
  return null;
}
