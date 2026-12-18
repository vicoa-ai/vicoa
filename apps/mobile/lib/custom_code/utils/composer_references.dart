import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '/custom_code/actions/index.dart' as actions;
import '/custom_code/utils/reference_links.dart';
import '/custom_code/widgets/reference_chip_controller.dart';

/// `#` references: pointing a message at another Vicoa thing.
///
/// `@` mentions a file; `#` mentions a *session*, *task* or *automation*. A
/// port of the web's `apps/web/lib/composer-references.ts`, kept line-for-line
/// where it matters so a message reads the same whichever client sent it.
///
/// A pick writes a link into the draft, `[#VIC-42](/dashboard/tasks/<id>)`
/// (reference_links.dart), which the composer draws as a chip. The link is
/// the reference: it carries the id, so a restored draft, a pasted link and a
/// picked row all count the same, and deleting the chip drops it. What the
/// agent is told about each one (its context block) is fetched beside the
/// draft and sent under the text.

/// One row of the `#` panel, as `GET /api/v1/references` returns it.
class ReferenceCandidate {
  const ReferenceCandidate({
    required this.kind,
    required this.id,
    required this.label,
    required this.token,
    this.meta,
    this.project,
    this.identifier,
    this.status,
  });

  /// `session`, `task` or `automation`.
  final String kind;
  final String id;
  final String label;

  /// Text after "#", e.g. `VIC-42`. Whitespace-free by construction.
  final String token;

  /// Where the thing lives: its project's name, else its folder.
  final String? meta;

  /// `{id, name, icon, icon_image_uri, updated_at}` when [meta] is a project.
  final Map<String, dynamic>? project;

  /// Tasks only, and only when the task has a key (`VIC-42`).
  final String? identifier;
  final String? status;

  factory ReferenceCandidate.fromJson(Map<String, dynamic> json) {
    final project = json['project'];
    return ReferenceCandidate(
      kind: json['kind']?.toString() ?? 'session',
      id: json['id']?.toString() ?? '',
      label: json['label']?.toString() ?? '',
      token: json['token']?.toString() ?? '',
      meta: json['meta']?.toString(),
      project: project is Map ? Map<String, dynamic>.from(project) : null,
      identifier: json['identifier']?.toString(),
      status: json['status']?.toString(),
    );
  }
}

/// A picked reference, carried alongside the draft until it is sent.
@immutable
class ComposerReference {
  const ComposerReference({
    required this.kind,
    required this.id,
    required this.token,
    required this.label,
    required this.context,
  });

  final String kind;
  final String id;
  final String token;
  final String label;

  /// The rendered block; empty when the expansion fetch failed.
  final String context;

  /// From `GET /api/v1/references/{kind}/{id}`.
  factory ComposerReference.fromDetail(Map<String, dynamic> json) =>
      ComposerReference(
        kind: json['kind']?.toString() ?? 'session',
        id: json['id']?.toString() ?? '',
        token: json['token']?.toString() ?? '',
        label: json['label']?.toString() ?? '',
        context: json['context']?.toString() ?? '',
      );

  /// What a pick is worth before its expansion arrives. See
  /// [fallbackReferenceContext].
  factory ComposerReference.fromCandidate(ReferenceCandidate item) =>
      ComposerReference(
        kind: item.kind,
        id: item.id,
        token: item.token,
        label: item.label,
        context: fallbackReferenceContext(item),
      );

  @override
  bool operator ==(Object other) =>
      other is ComposerReference &&
      other.kind == kind &&
      other.id == id &&
      other.token == token &&
      other.label == label &&
      other.context == context;

  @override
  int get hashCode => Object.hash(kind, id, token, label, context);
}

const Map<String, String> _kindNoun = {
  'session': 'Session',
  'task': 'Task',
  'automation': 'Automation',
};

/// The one line a reference is worth before its expansion arrives.
///
/// A pick inserts its token instantly and fetches the full block behind it, so
/// a send in that window (or after a failed fetch) would otherwise ship a
/// `#token` the agent has no way to resolve.
String fallbackReferenceContext(ReferenceCandidate item) {
  final noun = _kindNoun[item.kind] ?? 'Session';
  final facts = [
    if (item.meta != null && item.meta!.isNotEmpty) item.meta!,
    'id: ${item.id}',
  ].join(' · ');
  return '$noun "${item.label}"\n$facts';
}

/// The trigger token the caret currently sits in.
@immutable
class TriggerToken {
  const TriggerToken(this.start, this.end, this.query);

  /// Index of the trigger character itself.
  final int start;

  /// Index just past the token (exclusive): the first whitespace, or EOL.
  final int end;

  /// Everything between the trigger and [end].
  final String query;

  @override
  bool operator ==(Object other) =>
      other is TriggerToken &&
      other.start == start &&
      other.end == end &&
      other.query == query;

  @override
  int get hashCode => Object.hash(start, end, query);

  @override
  String toString() => 'TriggerToken($start, $end, "$query")';
}

final RegExp _whitespace = RegExp(r'\s');

/// Find the [trigger]-led token the caret is inside, or null.
///
/// The trigger must start the text or follow whitespace, and the caret must
/// sit within the token it opens, the same rules `@` uses, so `@` and `#` can
/// never both claim the caret.
TriggerToken? detectTriggerToken(String text, int cursor, String trigger) {
  if (text.isEmpty) return null;
  final start = text.lastIndexOf(trigger, math.max(0, cursor - 1));
  if (start == -1) return null;

  final after = text.substring(start + 1);
  final whitespaceIndex = after.indexOf(_whitespace);
  final end =
      whitespaceIndex == -1 ? text.length : start + 1 + whitespaceIndex;
  if (cursor < start || cursor > end) return null;
  if (start != 0 && !_whitespace.hasMatch(text[start - 1])) return null;

  return TriggerToken(start, end, text.substring(start + 1, end));
}

/// Replace [token]'s slice with `<trigger><value>`, leaving the caret after it.
({String text, int cursor}) replaceTriggerToken(
  String text,
  TriggerToken token,
  String trigger,
  String value,
) {
  final before = text.substring(0, token.start);
  final after = text.substring(token.end);
  final needsSpace = after.isEmpty || !after.startsWith(' ');
  final inserted = '$trigger$value${needsSpace ? ' ' : ''}';
  return (
    text: '$before$inserted$after',
    cursor: before.length + inserted.length,
  );
}

/// How far back from the caret a `#` still opens the panel. Titles run to a
/// few words; past this the `#` is something else (an issue number, a
/// heading) and the text after it is just the message.
const int _maxReferenceQuery = 64;

/// The `#` query the caret is typing, spaces included, so a title can be
/// searched by its words (`#fix diff editor`). A chip or a line break ends
/// the search. Whether a query with a space is still a query is for the panel
/// to judge: it stops asking once one finds nothing.
TriggerToken? detectReferenceQuery(String text, int cursor) {
  final floor = math.max(0, cursor - _maxReferenceQuery - 1);
  for (var i = cursor - 1; i >= floor; i--) {
    final ch = text[i];
    if (ch == '\n' || ch == kChipChar) return null;
    if (ch != '#') continue;
    if (i > 0 && !_whitespace.hasMatch(text[i - 1])) return null;
    final query = text.substring(i + 1, cursor);
    if (query.startsWith(_whitespace)) return null;
    return TriggerToken(i, cursor, query);
  }
  return null;
}

/// Add [next], replacing what was known about the same item.
List<ComposerReference> addReference(
  List<ComposerReference> refs,
  ComposerReference next,
) =>
    [...refs.where((r) => !(r.kind == next.kind && r.id == next.id)), next];

String fallbackLinkContext(String kind, String id, String label) => '${_kindNoun[kind] ?? 'Session'} $label\nid: $id';

/// The references [text] links to, first-linked first, each once: what is
/// known about each, else what its link says.
List<ComposerReference> activeReferences(
  List<ComposerReference> known,
  String text,
) {
  final out = <ComposerReference>[];
  for (final link in referenceLinksIn(text)) {
    final kind = link.target.kind.name;
    final id = link.target.id;
    if (out.any((r) => r.kind == kind && r.id == id)) continue;
    out.add(known.where((r) => r.kind == kind && r.id == id).firstOrNull ??
        ComposerReference(
          kind: kind,
          id: id,
          token: link.label.replaceFirst(RegExp('^#'), ''),
          label: link.label,
          context: fallbackLinkContext(kind, id, link.label),
        ));
  }
  return out;
}

const String referenceBlockHeader = 'Referenced with # in Vicoa:';

/// The context block appended to the outgoing message.
///
/// Sent as text rather than resolved by the agent on demand: the agent may
/// have no Vicoa CLI on its PATH, and a reference the user typed is context
/// they have already decided is relevant.
String buildReferenceBlock(List<ComposerReference> refs) {
  final blocks = refs
      .map((ref) => ref.context.trim())
      .where((block) => block.isNotEmpty)
      .toList();
  if (blocks.isEmpty) return '';
  return [referenceBlockHeader, '', blocks.join('\n\n')].join('\n');
}

/// Typed text + reference blocks, in the order the agent reads.
String composeOutgoingMessage(String body, List<ComposerReference> refs) {
  final block = buildReferenceBlock(refs);
  if (block.isEmpty) return body;
  return body.isNotEmpty ? '$body\n\n---\n$block' : block;
}

/// The tasks a send referenced, first-typed first, each once.
///
/// A `#` to a task only notes the session in that task's activity
/// (`apiRecordTaskReferences`); it never files the session under the task or
/// moves its status. That is starting a session from the task, not naming it
/// in a message. Mirrors the web's `referencedTaskIds`.
List<String> referencedTaskIds(List<ComposerReference> refs) {
  final ids = <String>[];
  for (final ref in refs) {
    if (ref.kind == 'task' && !ids.contains(ref.id)) ids.add(ref.id);
  }
  return ids;
}

/// The `#` picker's state for one composer: the panel (query → candidates)
/// and what is known about the items the draft links to.
///
/// The `@` panel filters a local file index; this one asks the server on
/// every (debounced) keystroke, because sessions, tasks and automations only
/// live there and change while you type.
mixin ComposerReferenceMixin {
  List<ReferenceCandidate> referenceCandidates = [];
  bool showReferenceSuggestions = false;
  bool isLoadingReferences = false;

  /// The backend has no `/references` route (an older deployment). The `#`
  /// trigger then stays inert rather than opening an empty panel every time.
  bool referencesUnavailable = false;

  /// Bumped on every panel or pick change; the chat page gates its rebuilds
  /// on it, the way it does on `fileMentionSuggestionsRevision`.
  int referenceRevision = 0;

  /// What is known about each item the draft links to: the picker's row until
  /// the full block arrives.
  List<ComposerReference> pendingReferences = [];

  static const Duration referenceDebounce = Duration(milliseconds: 150);

  Timer? _referenceDebounceTimer;
  int _referenceQuerySequence = 0;
  String? _referenceQuery;

  TriggerToken? _deadEndQuery;

  final Set<String> _requestedReferences = {};

  ReferenceChipController get referenceTextController;
  VoidCallback? get referenceOnStateChanged;

  /// Whether `#` opens the picker on this composer. The chat turns it off for
  /// a session the viewer doesn't own: the candidates are the viewer's own
  /// things, and a referenced task would be noted against someone else's
  /// session.
  bool get referencesEnabled => true;

  /// The `@` panel is open. A `#` query runs on past spaces, so it can also
  /// cover an `@` word being typed; `@` wins.
  bool get referencesYieldToMentions => false;

  /// The session doing the referencing; dropped from the candidates.
  String? get referenceExcludeSessionId => null;

  /// Seam for tests. Throws [actions.ApiException] as the request does.
  Future<List<ReferenceCandidate>> fetchReferenceCandidates(
      String query) async {
    final items = await actions.apiListReferences(query,
        excludeSessionId: referenceExcludeSessionId);
    return items.map(ReferenceCandidate.fromJson).toList();
  }

  /// Seam for tests. Null when the expansion failed.
  Future<ComposerReference?> fetchReferenceDetail(
      String kind, String id) async {
    final json = await actions.apiGetReference(kind, id);
    return json == null ? null : ComposerReference.fromDetail(json);
  }

  void _notifyReferences() {
    referenceRevision++;
    referenceOnStateChanged?.call();
  }

  int _referenceCaret(String text) {
    final selection = referenceTextController.selection;
    return selection.isValid && selection.baseOffset >= 0
        ? selection.baseOffset.clamp(0, text.length)
        : text.length;
  }

  /// Open, update or close the panel for the caret's position in [text].
  void filterReferences(String text) {
    syncReferenceDetails();
    if (!referencesEnabled || referencesUnavailable || referencesYieldToMentions) {
      hideReferenceSuggestions();
      return;
    }
    final token = detectReferenceQuery(text, _referenceCaret(text));
    final settled = _deadEndQuery;
    if (token == null ||
        (settled != null && settled.start == token.start && token.query.startsWith(settled.query))) {
      hideReferenceSuggestions();
      return;
    }
    if (showReferenceSuggestions && token.query == _referenceQuery) return;

    _referenceQuery = token.query;
    final sequence = ++_referenceQuerySequence;
    _referenceDebounceTimer?.cancel();
    // Open right away on the previous rows (or "Searching…"), so the panel
    // doesn't blank between keystrokes while the request is in flight.
    showReferenceSuggestions = true;
    isLoadingReferences = true;
    _notifyReferences();

    _referenceDebounceTimer = Timer(referenceDebounce, () async {
      try {
        final items = await fetchReferenceCandidates(token.query);
        if (sequence != _referenceQuerySequence) return;
        if (items.isEmpty && token.query.contains(_whitespace)) {
          _deadEndQuery = token;
          hideReferenceSuggestions();
          return;
        }
        referenceCandidates = items;
      } on actions.ApiException catch (e) {
        if (sequence != _referenceQuerySequence) return;
        if (e.statusCode == 404) {
          referencesUnavailable = true;
          hideReferenceSuggestions();
          return;
        }
        referenceCandidates = [];
      } catch (e) {
        if (sequence != _referenceQuerySequence) return;
        debugPrint('Error loading # references: $e');
        referenceCandidates = [];
      }
      isLoadingReferences = false;
      _notifyReferences();
    });
  }

  /// Close the panel and drop its rows, so reopening `#` never flashes the
  /// previous matches before the new request lands.
  void hideReferenceSuggestions() {
    _referenceDebounceTimer?.cancel();
    _referenceQuerySequence++;
    _referenceQuery = null;
    final changed = showReferenceSuggestions ||
        referenceCandidates.isNotEmpty ||
        isLoadingReferences;
    showReferenceSuggestions = false;
    referenceCandidates = [];
    isLoadingReferences = false;
    if (changed) _notifyReferences();
  }

  /// A row was picked: a chip takes the place of the `#` query, the row
  /// stands in for the item until its full block arrives (a failed fetch
  /// keeps the one-line fallback).
  void insertReference(ReferenceCandidate item) {
    final kind = referenceKindNamed(item.kind);
    if (kind == null) return;
    final controller = referenceTextController;
    final text = controller.text;
    final caret = _referenceCaret(text);
    final token = detectReferenceQuery(text, caret);
    controller.replaceRangeWithChip(token?.start ?? caret, caret, ComposerChip((kind: kind, id: item.id), '#${item.token}'));
    if (!pendingReferences.any((r) => r.kind == item.kind && r.id == item.id)) {
      pendingReferences = addReference(pendingReferences, ComposerReference.fromCandidate(item));
    }
    _deadEndQuery = null;
    hideReferenceSuggestions();
    _notifyReferences();
    _requestReference(item.kind, item.id);
  }

  /// Ask for the block of each chip nothing has been asked for yet: a link
  /// that came with a restored draft, a paste or a queued message put back.
  void syncReferenceDetails() {
    if (!referencesEnabled || referencesUnavailable) return;
    for (final chip in referenceTextController.chips) {
      _requestReference(chip.target.kind.name, chip.target.id);
    }
  }

  void _requestReference(String kind, String id) {
    if (!_requestedReferences.add('$kind:$id')) return;
    unawaited(fetchReferenceDetail(kind, id).then((detail) {
      if (detail == null || !_requestedReferences.contains('$kind:$id')) return;
      pendingReferences = addReference(pendingReferences, detail);
      _notifyReferences();
    }));
  }

  /// What a send of [markdown] attaches: its links, each with what is known
  /// about it.
  List<ComposerReference> liveReferences(String markdown) =>
      activeReferences(pendingReferences, markdown.trim());

  /// Forget the picks (after a send). The panel closes too.
  void clearPendingReferences() {
    final hadRefs = pendingReferences.isNotEmpty;
    pendingReferences = [];
    _requestedReferences.clear();
    _deadEndQuery = null;
    hideReferenceSuggestions();
    if (hadRefs) _notifyReferences();
  }

  void disposeComposerReferenceMixin() {
    _referenceDebounceTimer?.cancel();
    _referenceDebounceTimer = null;
  }
}
