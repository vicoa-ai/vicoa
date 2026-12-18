import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

import 'package:vicoa/custom_code/utils/reference_items.dart';
import 'package:vicoa/custom_code/utils/reference_links.dart';
import 'package:vicoa/custom_code/widgets/reference_chip.dart';
import 'package:vicoa/custom_code/widgets/reference_chip_controller.dart';

import '../../support/fake_vicoa_api.dart';

const _a = '11111111-1111-4111-8111-111111111111';
const _b = '22222222-2222-4222-8222-222222222222';
const _linkA = '[#VIC-1](/dashboard/tasks/$_a)';
const _linkB = '[#VIC-2](/dashboard/tasks/$_b)';
const _x = kChipChar;

ReferenceChipController _withChips() => ReferenceChipController(markdown: 'see $_linkA$_linkB end');

void _edit(ReferenceChipController controller, String text, int caret) =>
    controller.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: caret));

List<String> _ids(ReferenceChipController controller) => [for (final chip in controller.chips) chip.target.id];

void main() {
  group('links and chips', () {
    test('a link becomes one chip and reads back as the same link', () {
      final c = ReferenceChipController(markdown: 'fix $_linkA now');
      expect(c.text, 'fix $_x now');
      expect(c.chips.single.target, (kind: ReferenceKind.task, id: _a));
      expect(c.chips.single.label, '#VIC-1');
      expect(c.markdown, 'fix $_linkA now');
      expect(c.selection, const TextSelection.collapsed(offset: 'fix $_x now'.length));
    });

    test('a label with brackets survives the trip', () {
      final link = referenceLinkMarkdown((kind: ReferenceKind.session, id: _a), '#a [b]');
      final c = ReferenceChipController(markdown: link);
      expect(c.chips.single.label, '#a [b]');
      expect(c.markdown, link);
    });

    test('a link to anything else stays text', () {
      const text = 'see [docs](/dashboard/settings) and [x](https://example.com)';
      final c = ReferenceChipController(markdown: text);
      expect(c.text, text);
      expect(c.chips, isEmpty);
    });

    test('a pasted link becomes a chip, the caret after it', () {
      final c = ReferenceChipController(markdown: 'ab');
      _edit(c, 'a${_linkB}b', 1 + _linkB.length);
      expect(c.text, 'a${_x}b');
      expect(c.selection.baseOffset, 2);
      expect(c.markdown, 'a${_linkB}b');
    });

    test('a link the keyboard is still composing waits', () {
      final c = ReferenceChipController();
      c.value = const TextEditingValue(
        text: _linkA,
        selection: TextSelection.collapsed(offset: _linkA.length),
        composing: TextRange(start: _linkA.length - 3, end: _linkA.length),
      );
      expect(c.chips, isEmpty);
      c.value = c.value.copyWith(composing: TextRange.empty);
      expect(c.text, _x);
    });
  });

  group('editing around chips', () {
    test('typing before and after keeps each chip in its place', () {
      final c = _withChips();
      expect(c.text, 'see $_x$_x end');
      _edit(c, 'so see $_x$_x end', 3);
      _edit(c, 'so see $_x$_x end!', 'so see $_x$_x end!'.length);
      expect(_ids(c), [_a, _b]);
      expect(c.markdown, 'so see $_linkA$_linkB end!');
    });

    test('a backspace takes the chip before the caret, even beside its twin', () {
      final c = _withChips();
      _edit(c, 'see $_x end', 'see '.length);
      expect(_ids(c), [_b]);

      final d = _withChips();
      _edit(d, 'see $_x end', 'see $_x'.length);
      expect(_ids(d), [_a]);
    });

    test('clearing drops every chip', () {
      final c = _withChips()..clear();
      expect(c.chips, isEmpty);
      expect(c.markdown, '');
    });

    test('an undo brings deleted chips back, in order', () {
      final c = _withChips();
      final before = c.value;
      _edit(c, 'see  end', 4);
      expect(c.chips, isEmpty);
      c.value = before;
      expect(_ids(c), [_a, _b]);
      expect(c.markdown, 'see $_linkA$_linkB end');
    });

    test('a stray placeholder from elsewhere is dropped', () {
      final c = ReferenceChipController(markdown: 'ab');
      _edit(c, 'a${_x}b', 2);
      expect(c.text, 'ab');
      expect(c.selection.baseOffset, 1);
    });

    test('replacing a range with a chip keeps a space that is already there', () {
      final c = ReferenceChipController(markdown: 'see #VI next');
      c.replaceRangeWithChip(4, 7, const ComposerChip((kind: ReferenceKind.task, id: _a), '#VIC-1'));
      expect(c.text, 'see $_x next');
      expect(c.selection.baseOffset, 5);

      final d = ReferenceChipController(markdown: 'see #VI');
      d.replaceRangeWithChip(4, 7, const ComposerChip((kind: ReferenceKind.task, id: _a), '#VIC-1'));
      expect(d.text, 'see $_x ');
      expect(d.selection.baseOffset, 6);
    });

    test('part of the text reads back with its chips as links', () {
      final c = _withChips();
      expect(c.markdownInside(const TextRange(start: 5, end: 10)), '$_linkB end');
    });
  });

  group('in a text field', () {
    late List<String> clipboard;
    late FakeVicoaApi api;

    setUpAll(() async {
      GoogleFonts.config.allowRuntimeFetching = false;
      await signInForTests();
    });

    setUp(() {
      ReferenceItems.instance.clear();
      api = FakeVicoaApi();
      api.responses.addAll({
        '/api/v1/tasks/$_a': {'id': _a, 'title': 'Alpha', 'identifier': 'VIC-1'},
        '/api/v1/tasks/$_b': {'id': _b, 'title': 'Beta', 'identifier': 'VIC-2'},
      });
      clipboard = [];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          final args = call.arguments;
          if (args is Map) clipboard.add(args['text'].toString());
        }
        return null;
      });
    });

    tearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));

    void fieldTest(String name, Future<void> Function(WidgetTester) body) => testWidgets(name, (tester) => api.run(() => body(tester)));

    Future<ReferenceChipController> pumpField(WidgetTester tester) async {
      final controller = _withChips();
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Actions(
            actions: controller.clipboardActions,
            child: TextField(controller: controller, contextMenuBuilder: controller.buildContextMenu, maxLines: 3, autofocus: true),
          ),
        ),
      ));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(TextField));
      await tester.pump();
      return controller;
    }

    Future<void> openMenu(WidgetTester tester, ReferenceChipController controller, TextSelection selection) async {
      controller.selection = selection;
      await tester.pump();
      expect(tester.state<EditableTextState>(find.byType(EditableText)).showToolbar(), isTrue);
      await tester.pumpAndSettle();
    }

    fieldTest('draws each chip with its title and leaves taps to the field', (tester) async {
      final controller = await pumpField(tester);
      expect(find.byType(ReferenceChip), findsNWidgets(2));
      final chip = tester.widget<ReferenceChip>(find.byType(ReferenceChip).first);
      expect(chip.interactive, isFalse);
      expect(find.text('VIC-1 Alpha', findRichText: true), findsOneWidget);

      await tester.tap(find.byType(ReferenceChip).first);
      await tester.pump();
      expect(controller.selection.isCollapsed, isTrue);
      expect(find.byType(BottomSheet), findsNothing);
    });

    fieldTest('the menu copies a selection with chips as links', (tester) async {
      final controller = await pumpField(tester);
      await openMenu(tester, controller, const TextSelection(baseOffset: 0, extentOffset: 5));
      await tester.tap(find.text('Copy'));
      await tester.pump();
      expect(clipboard, ['see $_linkA']);
    });

    fieldTest('the menu cuts too', (tester) async {
      final controller = await pumpField(tester);
      await openMenu(tester, controller, const TextSelection(baseOffset: 4, extentOffset: 6));
      await tester.tap(find.text('Cut'));
      await tester.pump();
      expect(clipboard, ['$_linkA$_linkB']);
      expect(controller.markdown, 'see  end');
      expect(controller.chips, isEmpty);
    });

    fieldTest('the keyboard copies chips as links', (tester) async {
      final controller = await pumpField(tester);
      controller.selection = const TextSelection(baseOffset: 4, extentOffset: 5);
      await tester.pump();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pump();
      expect(clipboard, [_linkA]);
    });

    fieldTest('plain text copies as usual', (tester) async {
      final controller = await pumpField(tester);
      controller.selection = const TextSelection(baseOffset: 0, extentOffset: 3);
      await tester.pump();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pump();
      expect(clipboard, ['see']);
    });
  });
}
