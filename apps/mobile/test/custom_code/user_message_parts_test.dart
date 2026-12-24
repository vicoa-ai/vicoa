import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/user_message_parts.dart';

const _task = '0f8fad5b-d9cb-469f-a165-70867728950e';
const _session = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const _header = 'Referenced with # in Vicoa:';
const _block = '$_header\n\nTask VIC-42: Fix the diff editor\nstatus: todo\nid: $_task\n\nSession "Fix the login page"\nid: $_session';

void main() {
  group('splitReferenceBlock', () {
    test('peels the block off under the rule', () {
      final split = splitReferenceBlock('see [#VIC-42](/dashboard/tasks/$_task)\n\n---\n$_block');
      expect(split.body, 'see [#VIC-42](/dashboard/tasks/$_task)');
      expect(split.references, _block);
    });

    test('a message that is only a block has no body', () {
      expect(splitReferenceBlock(_block), (body: '', references: _block));
    });

    test('keeps passages picked with Add to chat in the body', () {
      const passages = '1. > quoted line\n   Comment: why';
      final split = splitReferenceBlock('hi\n\n---\n$passages\n\n---\n$_block');
      expect(split.body, 'hi\n\n---\n$passages');
    });

    test('a rule the user typed is just text', () {
      const text = 'above\n\n---\nbelow';
      expect(splitReferenceBlock(text), (body: text, references: null));
    });
  });

  group('userMessageShown', () {
    test('leaves out the details, and still links a bare token they name', () {
      expect(userMessageShown('look at #VIC-42\n\n---\n$_block'), 'look at [#VIC-42](/dashboard/tasks/$_task)');
    });

    test('a message that is only a block shows it', () {
      expect(userMessageShown(_block), _block);
    });
  });

  group('linkLegacyReferences', () {
    test('turns each #token the block names into a link', () {
      expect(
        linkLegacyReferences('look at #VIC-42 and #fix-the-login-page.', _block),
        'look at [#VIC-42](/dashboard/tasks/$_task) and [#fix-the-login-page](/dashboard/sessions/$_session).',
      );
    });

    test('leaves a token the block does not name, or one glued to a word', () {
      expect(linkLegacyReferences('#VIC-7 and issue#VIC-42', _block), '#VIC-7 and issue#VIC-42');
    });

    test('does nothing without a block', () {
      expect(linkLegacyReferences('#VIC-42', null), '#VIC-42');
    });
  });

  test('referencePreview shows each link as its label', () {
    expect(referencePreview('see [#VIC-42](/dashboard/tasks/$_task) now'), 'see #VIC-42 now');
  });
}
