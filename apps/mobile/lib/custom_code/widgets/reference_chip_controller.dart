import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '/custom_code/utils/reference_links.dart';
import '/custom_code/widgets/reference_chip.dart';

/// What stands in for a chip in the field's text. An inline widget takes
/// exactly one character, and this is the one iOS uses for its own inline
/// attachments, so keyboards treat it as a single unit.
const String kChipChar = '￼';
const int _chipUnit = 0xFFFC;

/// A `#` reference in the composer, drawn as a chip.
@immutable
class ComposerChip {
  const ComposerChip(this.target, this.label);

  final ReferenceTarget target;

  /// The link text, `#VIC-42`.
  final String label;

  String get markdown => referenceLinkMarkdown(target, label);

  @override
  bool operator ==(Object other) => other is ComposerChip && other.target == target && other.label == label;

  @override
  int get hashCode => Object.hash(target, label);
}

int _chipsIn(String text, int start, int end) {
  var count = 0;
  for (var i = start; i < end; i++) {
    if (text.codeUnitAt(i) == _chipUnit) count++;
  }
  return count;
}

class _Splice {
  const _Splice(this.start, this.end, this.replacement);
  final int start;
  final int end;
  final String replacement;
}

/// Where [offset] lands once [splices] (in order, not overlapping) are made:
/// one inside a replaced range ends up after its replacement.
int _mapOffset(int offset, List<_Splice> splices) {
  if (offset < 0) return offset;
  var shift = 0;
  for (final s in splices) {
    if (offset <= s.start) break;
    if (offset < s.end) return s.start + shift + s.replacement.length;
    shift += s.replacement.length - (s.end - s.start);
  }
  return offset + shift;
}

TextEditingValue _splice(TextEditingValue value, List<_Splice> splices) {
  if (splices.isEmpty) return value;
  final text = StringBuffer();
  var at = 0;
  for (final s in splices) {
    text
      ..write(value.text.substring(at, s.start))
      ..write(s.replacement);
    at = s.end;
  }
  text.write(value.text.substring(at));
  final selection = value.selection;
  final composing = value.composing;
  final composingStart = _mapOffset(composing.start, splices);
  final composingEnd = _mapOffset(composing.end, splices);
  return TextEditingValue(
    text: text.toString(),
    selection: selection.isValid
        ? selection.copyWith(
            baseOffset: _mapOffset(selection.baseOffset, splices),
            extentOffset: _mapOffset(selection.extentOffset, splices),
          )
        : selection,
    composing: composing.isValid && composingStart < composingEnd ? TextRange(start: composingStart, end: composingEnd) : TextRange.empty,
  );
}

/// A composer's text with its `#` references drawn as chips.
///
/// The field holds one [kChipChar] per chip, as an inline widget needs, and
/// [chips] lists what each one is, in order. [markdown] is what the composer
/// stands for: each chip as its link, `[#VIC-42](/dashboard/tasks/…)`, the
/// form the web composer sends and stores. Text set or pasted with such a
/// link in it becomes a chip, so a draft round-trips through [markdown].
class ReferenceChipController extends TextEditingController {
  ReferenceChipController({String? markdown}) {
    if (markdown != null) setMarkdown(markdown);
  }

  List<ComposerChip> _chips = const [];

  /// Chips an edit took out, newest last, so undoing it brings them back.
  final List<ComposerChip> _removed = [];
  static const int _keepRemoved = 32;

  List<ComposerChip> get chips => List.unmodifiable(_chips);

  String get markdown => markdownInside(TextRange(start: 0, end: text.length));

  /// [range] of the text with each chip written as its link.
  String markdownInside(TextRange range) {
    final text = this.text;
    var index = _chipsIn(text, 0, range.start);
    final out = StringBuffer();
    for (var i = range.start; i < range.end; i++) {
      final unit = text.codeUnitAt(i);
      if (unit == _chipUnit && index < _chips.length) {
        out.write(_chips[index++].markdown);
      } else {
        out.writeCharCode(unit);
      }
    }
    return out.toString();
  }

  /// Replace the whole text, the caret at its end.
  void setMarkdown(String markdown) => value = TextEditingValue(text: markdown, selection: TextSelection.collapsed(offset: markdown.length));

  /// Put [chip] in place of `[start, end)`, followed by a space unless one is
  /// there already, and leave the caret after it.
  void replaceRangeWithChip(int start, int end, ComposerChip chip) {
    final text = this.text;
    final inserted = text.substring(end).startsWith(' ') ? kChipChar : '$kChipChar ';
    final index = _chipsIn(text, 0, start);
    final dropped = _chipsIn(text, start, end);
    _remember(_chips.sublist(index, index + dropped));
    _chips = [..._chips.sublist(0, index), chip, ..._chips.sublist(index + dropped)];
    super.value = TextEditingValue(
      text: text.replaceRange(start, end, inserted),
      selection: TextSelection.collapsed(offset: start + inserted.length),
    );
  }

  @override
  set value(TextEditingValue newValue) {
    final next = _keepChips(value.text, newValue);
    super.value = _linkToChips(next);
  }

  void _remember(List<ComposerChip> chips) {
    _removed.addAll(chips);
    if (_removed.length > _keepRemoved) _removed.removeRange(0, _removed.length - _keepRemoved);
  }

  /// Match the chips to [next]'s placeholders: the edit changed one stretch of
  /// the text, so the chips before and after it stay. A placeholder that comes
  /// with the edit is a chip it moved or an undo putting one back; one that is
  /// neither (pasted from elsewhere) is dropped.
  TextEditingValue _keepChips(String old, TextEditingValue next) {
    final text = next.text;
    if (text == old) return next;
    final shorter = math.min(old.length, text.length);
    // The edit happened at the caret, so the shared start stops there: after a
    // backspace between two chips it was the first that went, not the second.
    final caret = next.selection.isValid ? next.selection.start : shorter;
    var head = 0;
    while (head < math.min(shorter, caret) && old.codeUnitAt(head) == text.codeUnitAt(head)) {
      head++;
    }
    var tail = 0;
    while (tail < shorter - head && old.codeUnitAt(old.length - 1 - tail) == text.codeUnitAt(text.length - 1 - tail)) {
      tail++;
    }
    final before = _chipsIn(old, 0, head);
    final edited = _chipsIn(old, head, old.length - tail);
    final taken = _chips.sublist(before, before + edited);
    final added = _chipsIn(text, head, text.length - tail);

    final fromEdit = math.min(added, taken.length);
    final fromUndo = math.min(added - fromEdit, _removed.length);
    final revived = _removed.sublist(_removed.length - fromUndo);
    _removed.removeRange(_removed.length - fromUndo, _removed.length);
    _remember(taken.sublist(fromEdit));

    final placed = [...taken.take(fromEdit), ...revived];
    final orphans = added - placed.length;
    final drops = <_Splice>[];
    for (var i = head; i < text.length - tail && drops.length < orphans; i++) {
      if (text.codeUnitAt(i) == _chipUnit) drops.add(_Splice(i, i + 1, ''));
    }
    _chips = [..._chips.sublist(0, before), ...placed, ..._chips.sublist(before + edited)];
    return _splice(next, drops);
  }

  /// Turn each reference link in [next] into a chip, except one the keyboard
  /// is still composing.
  TextEditingValue _linkToChips(TextEditingValue next) {
    final composing = next.composing;
    final links = [
      for (final link in referenceLinksIn(next.text))
        if (!next.text.substring(link.start, link.end).contains(kChipChar) &&
            !(composing.isValid && composing.start < link.end && link.start < composing.end))
          link,
    ];
    if (links.isEmpty) return next;
    final chips = [..._chips];
    for (final (i, link) in links.indexed) {
      chips.insert(_chipsIn(next.text, 0, link.start) + i, ComposerChip(link.target, link.label));
    }
    _chips = chips;
    return _splice(next, [for (final link in links) _Splice(link.start, link.end, kChipChar)]);
  }

  @override
  TextSpan buildTextSpan({required BuildContext context, TextStyle? style, required bool withComposing}) {
    final text = this.text;
    if (_chips.isEmpty || !text.contains(kChipChar)) {
      return super.buildTextSpan(context: context, style: style, withComposing: withComposing);
    }
    final composing = withComposing && value.isComposingRangeValid ? value.composing : TextRange.empty;
    final underlined = (style ?? const TextStyle()).merge(const TextStyle(decoration: TextDecoration.underline));
    final children = <InlineSpan>[];
    void addText(int start, int end) {
      if (start >= end) return;
      if (!composing.isValid || composing.end <= start || composing.start >= end) {
        children.add(TextSpan(text: text.substring(start, end)));
        return;
      }
      final from = math.max(start, composing.start);
      final to = math.min(end, composing.end);
      if (start < from) children.add(TextSpan(text: text.substring(start, from)));
      children.add(TextSpan(text: text.substring(from, to), style: underlined));
      if (to < end) children.add(TextSpan(text: text.substring(to, end)));
    }

    var runStart = 0;
    var index = 0;
    for (var i = 0; i < text.length; i++) {
      if (text.codeUnitAt(i) != _chipUnit) continue;
      addText(runStart, i);
      final chip = index < _chips.length ? _chips[index++] : null;
      children.add(chip == null
          ? const TextSpan(text: kChipChar)
          : referenceChipSpan(chip.target, chip.label, style ?? const TextStyle(), interactive: false));
      runStart = i + 1;
    }
    addText(runStart, text.length);
    return TextSpan(style: style, children: children);
  }

  bool _selectsChip(TextEditingValue value) {
    final selection = value.selection;
    return selection.isValid && !selection.isCollapsed && selection.textInside(value.text).contains(kChipChar);
  }

  /// Copy (or cut) the selection with its chips as links, so what lands on the
  /// clipboard reads back as the same chips.
  void _copySelection(EditableTextState state, {required bool cut}) {
    final value = state.textEditingValue;
    final selection = value.selection;
    if (!selection.isValid || selection.isCollapsed) return;
    unawaited(Clipboard.setData(ClipboardData(text: markdownInside(selection))));
    if (cut) {
      state.userUpdateTextEditingValue(
        TextEditingValue(text: value.text.replaceRange(selection.start, selection.end, ''), selection: TextSelection.collapsed(offset: selection.start)),
        SelectionChangedCause.toolbar,
      );
      state.hideToolbar();
    } else {
      state.hideToolbar(false);
      if (defaultTargetPlatform == TargetPlatform.android) {
        state.userUpdateTextEditingValue(value.copyWith(selection: TextSelection.collapsed(offset: selection.end)), SelectionChangedCause.toolbar);
      }
    }
    state.clipboardStatus.update();
  }

  /// The field's `contextMenuBuilder`: the platform's usual menu, with Copy and
  /// Cut swapped for [_copySelection] while the selection holds a chip.
  Widget buildContextMenu(BuildContext context, EditableTextState state) {
    final chipped = _selectsChip(state.textEditingValue);
    if (SystemContextMenu.isSupportedByField(state)) {
      if (!chipped) return SystemContextMenu.editableText(editableTextState: state);
      final labels = MaterialLocalizations.of(context);
      return SystemContextMenu.editableText(
        editableTextState: state,
        items: [
          for (final item in SystemContextMenu.getDefaultItems(state))
            if (item is IOSSystemContextMenuItemCut)
              IOSSystemContextMenuItemCustom(title: labels.cutButtonLabel, onPressed: () => _copySelection(state, cut: true))
            else if (item is IOSSystemContextMenuItemCopy)
              IOSSystemContextMenuItemCustom(title: labels.copyButtonLabel, onPressed: () => _copySelection(state, cut: false))
            else
              item,
        ],
      );
    }
    if (!chipped) return AdaptiveTextSelectionToolbar.editableText(editableTextState: state);
    return AdaptiveTextSelectionToolbar.buttonItems(
      anchors: state.contextMenuAnchors,
      buttonItems: [
        for (final item in state.contextMenuButtonItems)
          switch (item.kind) {
            ContextMenuButtonKind.cut => item.copyWith(onPressed: () => _copySelection(state, cut: true)),
            ContextMenuButtonKind.copy => item.copyWith(onPressed: () => _copySelection(state, cut: false)),
            _ => item,
          },
      ],
    );
  }

  /// For an `Actions` around the field: the keyboard's copy and cut, chip-aware.
  late final Map<Type, Action<Intent>> clipboardActions = {CopySelectionTextIntent: _ChipCopyAction(this)};
}

class _ChipCopyAction extends ContextAction<CopySelectionTextIntent> {
  _ChipCopyAction(this.controller);

  final ReferenceChipController controller;

  @override
  Object? invoke(CopySelectionTextIntent intent, [BuildContext? context]) {
    final value = controller.value;
    if (!controller._selectsChip(value)) return callingAction?.invoke(intent);
    final selection = value.selection;
    unawaited(Clipboard.setData(ClipboardData(text: controller.markdownInside(selection))));
    if (intent.collapseSelection) {
      controller.value = TextEditingValue(
        text: value.text.replaceRange(selection.start, selection.end, ''),
        selection: TextSelection.collapsed(offset: selection.start),
      );
    }
    return null;
  }
}
