import '/custom_code/utils/composer_references.dart';
import '/custom_code/utils/reference_links.dart';

/// A sent user message, split into what the person typed and the details of
/// each `#` reference the composer added under a `---` rule. A port of the
/// reference half of the web's `apps/web/lib/user-message-parts.ts`: nothing
/// is stored beside the message, so every client reads the same text.

const String _rule = '\n\n---\n';

/// [text] as typed, and its references block (header included) or null.
({String body, String? references}) splitReferenceBlock(String text) {
  if (text.startsWith('$referenceBlockHeader\n')) return (body: '', references: text);
  final at = text.lastIndexOf('$_rule$referenceBlockHeader\n');
  if (at == -1) return (body: text, references: null);
  return (body: text.substring(0, at), references: text.substring(at + _rule.length));
}

const int _maxTokenChars = 32;

/// The backend's `slugify_token`: how a message sent before references were
/// links named a session or automation (`#fix-the-diff-editor`).
String _slugify(String label) {
  final slug = label.toLowerCase().replaceAll(RegExp('[^a-z0-9]+'), '-').replaceAll(RegExp(r'^-+|-+$'), '');
  final cut = slug.length > _maxTokenChars ? slug.substring(0, _maxTokenChars) : slug;
  return cut.replaceAll(RegExp(r'-+$'), '');
}

final RegExp _contextId = RegExp(r'\bid: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b', caseSensitive: false);

/// `#token` → the item it named, read from the details block of a message
/// sent before references were written as links: each entry opens with what
/// it is (`Task VIC-42: …`, `Session "…"`) and lists its `id:`.
Map<String, ReferenceTarget> _tokensFromContext(String block) {
  final tokens = <String, ReferenceTarget>{};
  final entries = block.substring(referenceBlockHeader.length).split(RegExp(r'\n\n(?=(?:Task|Session|Automation) )'));
  for (final entry in entries) {
    final text = entry.trim();
    final id = _contextId.firstMatch(text)?.group(1)?.toLowerCase();
    if (id == null) continue;
    final keyed = RegExp(r'^Task ([A-Z][A-Z0-9]*-\d+): ').firstMatch(text);
    if (keyed != null) {
      tokens[keyed.group(1)!] = (kind: ReferenceKind.task, id: id);
      continue;
    }
    final named = RegExp(r'^(Task|Session|Automation) "(.*)"').firstMatch(text);
    if (named == null) continue;
    final kind = referenceKindNamed(named.group(1)!.toLowerCase());
    final slug = _slugify(named.group(2)!);
    if (kind != null && slug.isNotEmpty) tokens[slug] = (kind: kind, id: id);
  }
  return tokens;
}

final RegExp _legacyToken = RegExp(r'(?<=^|\s)#([A-Za-z0-9][\w-]*)');

/// [body] with each bare `#token` its [references] block names written as a
/// link, so a message sent before references were links shows chips too.
String linkLegacyReferences(String body, String? references) {
  if (references == null || !body.contains('#')) return body;
  final tokens = _tokensFromContext(references);
  if (tokens.isEmpty) return body;
  return body.replaceAllMapped(_legacyToken, (m) {
    final token = m.group(1)!;
    final target = tokens[token] ?? tokens[token.toLowerCase()];
    return target == null ? m.group(0)! : referenceLinkMarkdown(target, m.group(0)!);
  });
}

/// The bubble leaves out the reference details: they are for the agent.
String userMessageShown(String text) {
  final split = splitReferenceBlock(text);
  if (split.body.trim().isEmpty) return text;
  return linkLegacyReferences(split.body, split.references);
}

/// The typed text with each reference link as its label, for a one-line
/// preview.
String referencePreview(String body) {
  final links = referenceLinksIn(body);
  if (links.isEmpty) return body;
  final out = StringBuffer();
  var at = 0;
  for (final link in links) {
    out
      ..write(body.substring(at, link.start))
      ..write(link.label);
    at = link.end;
  }
  out.write(body.substring(at));
  return out.toString();
}
