/// A port of the web's `apps/web/lib/reference-links.ts`: both must accept
/// and write the same links.
library;

enum ReferenceKind { task, session, automation }

typedef ReferenceTarget = ({ReferenceKind kind, String id});

ReferenceKind? referenceKindNamed(String? name) {
  for (final kind in ReferenceKind.values) {
    if (kind.name == name) return kind;
  }
  return null;
}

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

/// The page a reference opens on the web.
String referenceHref(ReferenceTarget target) => switch (target.kind) {
      ReferenceKind.task => '/dashboard/tasks/${target.id}',
      ReferenceKind.session => '/dashboard/sessions/${target.id}',
      ReferenceKind.automation => '/dashboard/automation?automation=${target.id}',
    };

/// A reference as markdown, `[#VIC-42](/dashboard/tasks/…)`, the label escaped
/// so a `]` in it can't end the link text early.
String referenceLinkMarkdown(ReferenceTarget target, String label) =>
    '[${label.replaceAllMapped(RegExp(r'[\\\[\]]'), (m) => '\\${m[0]}')}](${referenceHref(target)})';

class ReferenceLinkMatch {
  const ReferenceLinkMatch(this.target, this.label, this.start, this.end);

  final ReferenceTarget target;

  /// The link text, escapes undone: `#VIC-42`.
  final String label;
  final int start;
  final int end;
}

final RegExp _link = RegExp(r'\[((?:\\.|[^\]\\\n])*)\]\((/dashboard/[^)\s]+)\)');

/// Every [referenceLinkMarkdown] link in [text], in order.
List<ReferenceLinkMatch> referenceLinksIn(String text) {
  if (!text.contains('](/dashboard/')) return const [];
  final out = <ReferenceLinkMatch>[];
  for (final match in _link.allMatches(text)) {
    final target = parseReferenceHref(match.group(2) ?? '');
    if (target == null) continue;
    final label = (match.group(1) ?? '').replaceAllMapped(RegExp(r'\\(.)'), (m) => m[1]!);
    out.add(ReferenceLinkMatch(target, label, match.start, match.end));
  }
  return out;
}
