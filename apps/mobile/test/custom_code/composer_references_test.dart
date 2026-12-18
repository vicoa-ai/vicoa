import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:vicoa/custom_code/actions/index.dart' as actions;
import 'package:vicoa/custom_code/utils/composer_references.dart';
import 'package:vicoa/custom_code/widgets/reference_chip_controller.dart';

const _taskId = '11111111-1111-4111-8111-111111111111';
const _sessionId = '22222222-2222-4222-8222-222222222222';
const _taskLink = '[#VIC-42](/dashboard/tasks/$_taskId)';

ComposerReference ref({
  String kind = 'task',
  String id = _taskId,
  String token = 'VIC-42',
  String label = 'Fix the diff editor',
  String context = 'Task VIC-42 — Fix the diff editor',
}) =>
    ComposerReference(
        kind: kind, id: id, token: token, label: label, context: context);

const _task = ReferenceCandidate(
  kind: 'task',
  id: _taskId,
  label: 'Fix the diff editor',
  token: 'VIC-42',
  meta: 'Vicoa',
  identifier: 'VIC-42',
  status: 'in_progress',
);

/// A composer with the network swapped out.
class _FakeComposer with ComposerReferenceMixin {
  _FakeComposer({this.enabled = true});

  final bool enabled;
  bool mentionOpen = false;
  final controller = ReferenceChipController();
  List<ReferenceCandidate> candidates = const [_task];
  Object? error;
  ComposerReference? detail;
  final queries = <String>[];
  int notifications = 0;

  final detailRequests = <String>[];

  @override
  ReferenceChipController get referenceTextController => controller;
  @override
  VoidCallback? get referenceOnStateChanged => () => notifications++;
  @override
  bool get referencesEnabled => enabled;
  @override
  bool get referencesYieldToMentions => mentionOpen;

  @override
  Future<List<ReferenceCandidate>> fetchReferenceCandidates(
      String query) async {
    queries.add(query);
    if (error != null) throw error!;
    return candidates;
  }

  @override
  Future<ComposerReference?> fetchReferenceDetail(
      String kind, String id) async {
    detailRequests.add('$kind:$id');
    return detail;
  }

  /// Type [text] with the caret at [caret] (end by default), as onChanged would.
  void type(String text, [int? caret]) {
    controller.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: caret ?? text.length),
    );
    filterReferences(controller.text);
  }
}

Future<void> _pastDebounce() => Future<void>.delayed(
    ComposerReferenceMixin.referenceDebounce + const Duration(milliseconds: 50));

void main() {
  group('detectTriggerToken', () {
    test('finds the token the caret is inside', () {
      const text = 'look at #VIC';
      expect(detectTriggerToken(text, text.length, '#'),
          const TriggerToken(8, 12, 'VIC'));
    });

    test('opens on a bare trigger', () {
      expect(detectTriggerToken('#', 1, '#'), const TriggerToken(0, 1, ''));
    });

    test('ignores a trigger glued to the previous word', () {
      expect(detectTriggerToken('issue#42', 8, '#'), isNull);
    });

    test('ignores a token the caret has moved past', () {
      const text = '#VIC-42 and then some more';
      expect(detectTriggerToken(text, text.length, '#'), isNull);
    });

    test('picks the token the caret is in, not the last one in the text', () {
      expect(detectTriggerToken('#one #two', 4, '#')?.query, 'one');
    });

    test('lets @ and # claim different tokens in the same line', () {
      const text = '@src/app.ts #VIC';
      expect(detectTriggerToken(text, text.length, '@'), isNull);
      expect(detectTriggerToken(text, text.length, '#')?.query, 'VIC');
    });

    test('is null on empty text', () {
      expect(detectTriggerToken('', 0, '#'), isNull);
    });
  });

  group('replaceTriggerToken', () {
    test('replaces the partial token and adds a trailing space', () {
      const text = 'look at #VIC';
      final token = detectTriggerToken(text, text.length, '#')!;
      final next = replaceTriggerToken(text, token, '#', 'VIC-42');
      expect(next.text, 'look at #VIC-42 ');
      expect(next.cursor, 16);
    });

    test('keeps the text that follows and does not double the space', () {
      const text = 'see #VI next';
      final token = detectTriggerToken(text, 7, '#')!;
      expect(replaceTriggerToken(text, token, '#', 'VIC-42').text,
          'see #VIC-42 next');
    });
  });

  group('detectReferenceQuery', () {
    test('runs on past spaces, so a title can be searched by its words', () {
      const text = 'see #fix diff editor';
      expect(detectReferenceQuery(text, text.length), const TriggerToken(4, 20, 'fix diff editor'));
    });

    test('ends at a chip or a line break', () {
      const chip = 'see #VIC-42 $kChipChar more';
      expect(detectReferenceQuery(chip, chip.length), isNull);
      expect(detectReferenceQuery('#one\ntwo', 8), isNull);
    });

    test('ignores a # glued to a word or followed by a space', () {
      expect(detectReferenceQuery('issue#42', 8), isNull);
      expect(detectReferenceQuery('# heading', 9), isNull);
    });

    test('gives up on a # too far back', () {
      final text = '#${'a' * 70}';
      expect(detectReferenceQuery(text, text.length), isNull);
    });
  });

  group('addReference', () {
    test('replaces what was known about the same item', () {
      final first = ref(context: 'Task "Fix"');
      final second = ref(context: 'Task VIC-42: Fix\nstatus: todo');
      expect(addReference([first], second), [second]);
    });

    test('keeps distinct items, in pick order', () {
      final task = ref();
      final session = ref(kind: 'session', id: _sessionId, token: 'zesty-quartz');
      expect(addReference([task], session).map((r) => r.token), ['VIC-42', 'zesty-quartz']);
    });
  });

  group('activeReferences', () {
    test('pairs each link with what is known about it, each once', () {
      final known = ref();
      expect(activeReferences([known], 'work on $_taskLink, then $_taskLink'), [known]);
    });

    test('drops a reference whose link the user deleted', () {
      expect(activeReferences([ref()], 'work on it please'), isEmpty);
    });

    test('a bare #token is just text', () {
      expect(activeReferences([ref()], 'see #VIC-42'), isEmpty);
    });

    test('a link nothing was fetched for is sent as its link says', () {
      final refs = activeReferences(const [], 'see [#zesty-quartz](/dashboard/sessions/$_sessionId)');
      expect(refs.single.kind, 'session');
      expect(refs.single.id, _sessionId);
      expect(refs.single.context, 'Session #zesty-quartz\nid: $_sessionId');
    });
  });

  group('buildReferenceBlock', () {
    test('joins each reference block under one header', () {
      final block = buildReferenceBlock([
        ref(context: 'Task VIC-42 — Fix it'),
        ref(kind: 'session', id: 's', token: 'z', context: 'Session "z"'),
      ]);
      expect(block,
          'Referenced with # in Vicoa:\n\nTask VIC-42 — Fix it\n\nSession "z"');
    });

    test('is empty when every expansion failed', () {
      expect(buildReferenceBlock([ref(context: '')]), '');
    });
  });

  group('composeOutgoingMessage', () {
    test('appends the block after the typed text', () {
      expect(
        composeOutgoingMessage('continue #VIC-42', [ref()]),
        'continue #VIC-42\n\n---\nReferenced with # in Vicoa:\n\n'
        'Task VIC-42 — Fix the diff editor',
      );
    });

    test('leaves the message untouched when nothing is referenced', () {
      expect(composeOutgoingMessage('plain text', []), 'plain text');
    });
  });

  group('referencedTaskIds', () {
    test('lists every referenced task, first-typed first, each once', () {
      final refs = [
        ref(kind: 'session', id: 's', token: 'z'),
        ref(id: 'task-a', token: 'VIC-42'),
        ref(id: 'task-b', token: 'VIC-43'),
        ref(id: 'task-a', token: 'VIC-42'),
      ];
      expect(referencedTaskIds(refs), ['task-a', 'task-b']);
    });

    test('is empty when no task was referenced', () {
      expect(referencedTaskIds([ref(kind: 'automation', id: 'x')]), isEmpty);
    });
  });

  group('ComposerReference.fromCandidate', () {
    test('stands in for the expansion until (or unless) it arrives', () {
      final composed = ComposerReference.fromCandidate(_task);
      expect(composed.token, 'VIC-42');
      expect(composed.context, 'Task "Fix the diff editor"\nVicoa · id: $_taskId');
      // A send in the fetch window still carries something resolvable.
      expect(buildReferenceBlock([composed]), contains('id: $_taskId'));
    });

    test('parses the API shape, including the project', () {
      final item = ReferenceCandidate.fromJson({
        'kind': 'session',
        'id': 's-1',
        'label': 'Refactor cache',
        'token': 'refactor-cache',
        'meta': 'Lighthouse',
        'project': {'id': 'p-1', 'name': 'Lighthouse', 'icon': null},
        'identifier': null,
        'status': 'ACTIVE',
      });
      expect(item.kind, 'session');
      expect(item.project?['name'], 'Lighthouse');
      expect(item.identifier, isNull);
    });
  });

  group('ComposerReferenceMixin', () {
    test('opens on "#" at once, then fills the panel after the debounce',
        () async {
      final c = _FakeComposer();
      c.type('look at #');
      expect(c.showReferenceSuggestions, isTrue);
      expect(c.isLoadingReferences, isTrue);
      expect(c.queries, isEmpty);

      await _pastDebounce();
      expect(c.queries, ['']);
      expect(c.isLoadingReferences, isFalse);
      expect(c.referenceCandidates.single.id, _taskId);
    });

    test('only the last of several quick keystrokes queries', () async {
      final c = _FakeComposer();
      c.type('#V');
      c.type('#VI');
      c.type('#VIC');
      await _pastDebounce();
      expect(c.queries, ['VIC']);
    });

    test('closes and drops the rows once the caret leaves the line',
        () async {
      final c = _FakeComposer();
      c.type('#VIC');
      await _pastDebounce();
      c.type('#VIC\ndone');
      expect(c.showReferenceSuggestions, isFalse);
      expect(c.referenceCandidates, isEmpty);
    });

    test('searches a title by its words', () async {
      final c = _FakeComposer();
      c.type('see #fix diff');
      await _pastDebounce();
      expect(c.queries, ['fix diff']);
      expect(c.showReferenceSuggestions, isTrue);
    });

    test('a query with a space that finds nothing is prose until edited back', () async {
      final c = _FakeComposer()..candidates = const [];
      c.type('#fix diff');
      await _pastDebounce();
      expect(c.showReferenceSuggestions, isFalse);

      c.type('#fix diff editor');
      await _pastDebounce();
      expect(c.showReferenceSuggestions, isFalse);
      expect(c.queries, ['fix diff']);

      c.type('#fix');
      expect(c.showReferenceSuggestions, isTrue);
    });

    test('a query without a space stays open on no rows', () async {
      final c = _FakeComposer()..candidates = const [];
      c.type('#zzz');
      await _pastDebounce();
      expect(c.showReferenceSuggestions, isTrue);
    });

    test('yields to the @ panel', () {
      final c = _FakeComposer()..mentionOpen = true;
      c.type('#fix @src');
      expect(c.showReferenceSuggestions, isFalse);
    });

    test('a pick puts a chip in place of the query and upgrades to the full block',
        () async {
      final c = _FakeComposer()
        ..detail = ref(context: 'Task VIC-42: Fix the diff editor\nstatus: todo');
      c.type('see #fix the');
      await _pastDebounce();

      c.insertReference(_task);
      expect(c.controller.text, 'see $kChipChar ');
      expect(c.controller.markdown, 'see $_taskLink ');
      expect(c.controller.selection.baseOffset, 'see $kChipChar '.length);
      expect(c.showReferenceSuggestions, isFalse);
      expect(c.pendingReferences.single.context,
          'Task "Fix the diff editor"\nVicoa · id: $_taskId');

      await Future<void>.delayed(Duration.zero);
      expect(c.pendingReferences.single.context, contains('status: todo'));
      expect(c.liveReferences(c.controller.markdown).single.context, contains('status: todo'));
    });

    test('a pick keeps the space that follows', () async {
      final c = _FakeComposer();
      c.type('see #VI next', 7);
      c.insertReference(_task);
      expect(c.controller.markdown, 'see $_taskLink next');
      expect(c.controller.selection.baseOffset, 5);
    });

    test('a failed expansion keeps the one-line fallback', () async {
      final c = _FakeComposer();
      c.type('#');
      c.insertReference(_task);
      await Future<void>.delayed(Duration.zero);
      expect(c.pendingReferences.single.context, contains('id: $_taskId'));
    });

    test('a link that came with a restored draft has its block fetched once', () async {
      final c = _FakeComposer()..detail = ref(context: 'Task VIC-42: Fix\nstatus: todo');
      c.controller.setMarkdown('continue $_taskLink');
      c.syncReferenceDetails();
      c.syncReferenceDetails();
      await Future<void>.delayed(Duration.zero);
      expect(c.detailRequests, ['task:$_taskId']);
      expect(c.liveReferences(c.controller.markdown).single.context, contains('status: todo'));
    });

    test('a 404 turns the trigger off for good', () async {
      final c = _FakeComposer()
        ..error = actions.ApiException('Not Found', 404);
      c.type('#');
      await _pastDebounce();
      expect(c.referencesUnavailable, isTrue);
      expect(c.showReferenceSuggestions, isFalse);

      c.type('#again');
      expect(c.showReferenceSuggestions, isFalse);
    });

    test('another failure just shows no rows', () async {
      final c = _FakeComposer()..error = actions.ApiException('Boom', 500);
      c.type('#');
      await _pastDebounce();
      expect(c.referencesUnavailable, isFalse);
      expect(c.showReferenceSuggestions, isTrue);
      expect(c.referenceCandidates, isEmpty);
      expect(c.isLoadingReferences, isFalse);
    });

    test('stays closed where references are disabled', () {
      final c = _FakeComposer(enabled: false);
      c.type('#');
      expect(c.showReferenceSuggestions, isFalse);
    });

    test('clearing forgets the picks', () {
      final c = _FakeComposer();
      c.type('#');
      c.insertReference(_task);
      c.clearPendingReferences();
      expect(c.pendingReferences, isEmpty);
      expect(c.liveReferences(_taskLink).single.context, 'Task #VIC-42\nid: $_taskId');
    });
  });
}
