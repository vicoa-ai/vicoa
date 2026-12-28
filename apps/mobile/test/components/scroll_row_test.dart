import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/components/scroll_row.dart';

Future<void> _show(WidgetTester tester, int count, {int startAt = 0}) => tester.pumpWidget(MaterialApp(
      home: Align(
        alignment: Alignment.topLeft,
        child: SizedBox(width: 290, height: 52, child: ScrollRow(itemExtent: 48, startAt: startAt, children: [for (var i = 0; i < count; i++) SizedBox.expand(key: ValueKey(i))])),
      ),
    ));

void main() {
  testWidgets('keeps the items as wide as asked while they all fit', (tester) async {
    await _show(tester, 6);
    expect(tester.getSize(find.byKey(const ValueKey(0))).width, 48);
  });

  testWidgets('cuts an item in half at the edge when there are more', (tester) async {
    await _show(tester, 7);
    final cut = tester.getRect(find.byKey(const ValueKey(5)));
    expect(cut.center.dx, moreOrLessEquals(290, epsilon: 0.5));
  });

  testWidgets('opens with the item to start at in view', (tester) async {
    await _show(tester, 12, startAt: 9);
    expect(tester.getRect(find.byKey(const ValueKey(9))).right, lessThanOrEqualTo(290));
  });
}
