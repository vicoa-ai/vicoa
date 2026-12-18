import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:vicoa/custom_code/utils/reference_items.dart';
import 'package:vicoa/custom_code/utils/reference_links.dart';
import 'package:vicoa/custom_code/widgets/markdown_text_builder.dart';
import 'package:vicoa/custom_code/widgets/reference_chip.dart';
import 'package:vicoa/custom_code/widgets/transcript_selection.dart';
import 'package:vicoa/l10n/app_localizations.dart';

import '../../support/fake_vicoa_api.dart';
import '../../support/in_app_link_harness.dart';

final alpha = uuid(1), nightly = uuid(2), session = uuid(3);

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(signInForTests);

  late FakeVicoaApi api;

  setUp(() {
    ReferenceItems.instance.clear();
    api = FakeVicoaApi();
    api.responses.addAll({
      '/api/v1/tasks/$alpha': {'id': alpha, 'title': 'Alpha', 'identifier': 'VIC-42'},
      '/api/v1/automations/$nightly': {'id': nightly, 'title': 'Nightly report'},
      '/api/v1/agent-instances/$session': {'id': session, 'name': 'Fix the login'},
    });
  });

  void messageTest(String name, String message, Future<void> Function(WidgetTester) body, {double textScale = 1.0}) => testWidgets(
        name,
        (tester) => api.run(() async {
          await tester.pumpWidget(MaterialApp(
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            home: Scaffold(
              body: Builder(
                builder: (context) => MediaQuery(
                  data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
                  child: TranscriptSelectionArea(
                    child: SingleChildScrollView(child: Builder(builder: (context) => buildMarkdownText(context, message, false, onSendMessage: (_) {}))),
                  ),
                ),
              ),
            ),
          ));
          await tester.pumpAndSettle();
          await body(tester);
        }),
      );

  messageTest('names each kind of item by its current title', '[#VIC-42](/dashboard/tasks/$alpha), [#nightly](/dashboard/automation?automation=$nightly), [that one](/dashboard/sessions/$session)', (tester) async {
    expect(chip('VIC-42 Alpha'), findsOneWidget);
    expect(find.descendant(of: chip('Alpha'), matching: find.byIcon(Icons.checklist_rounded)), findsOneWidget);
    expect(find.descendant(of: chip('Nightly report'), matching: find.byIcon(Icons.schedule_rounded)), findsOneWidget);
    expect(find.descendant(of: chip('Fix the login'), matching: find.byIcon(Icons.chat_bubble_outline_rounded)), findsOneWidget);
  });

  messageTest('keeps the link’s own text when the item can’t be read', 'See [#VIC-99](/dashboard/tasks/${uuid(99)}).', (tester) async {
    expect(chip('VIC-99'), findsOneWidget);
  });

  messageTest('an item linked twice is read once', '[#VIC-42](/dashboard/tasks/$alpha)\n\n- again [#VIC-42](/dashboard/tasks/$alpha)', (tester) async {
    expect(chip('Alpha'), findsNWidgets(2));
    expect(api.getsOf('/api/v1/tasks/$alpha'), 1);
  });

  messageTest('is drawn in bold text, a list, a quote and a table', '''
**[#VIC-42](/dashboard/tasks/$alpha)**

- item [#VIC-42](/dashboard/tasks/$alpha)

> quote [#VIC-42](/dashboard/tasks/$alpha)

| Task | State |
|---|---|
| [#VIC-42](/dashboard/tasks/$alpha) | done |''', (tester) async {
    expect(chip('Alpha'), findsNWidgets(4));
    expect(tester.takeException(), isNull);
  });

  messageTest('grows with the text size once, not twice', '[#VIC-42](/dashboard/tasks/$alpha)', (tester) async {
    final doubled = tester.getRect(find.byType(ReferenceChip)).height;
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Align(alignment: Alignment.topLeft, child: Text.rich(TextSpan(children: [
      referenceChipSpan((kind: tester.widget<ReferenceChip>(find.byType(ReferenceChip)).target.kind, id: alpha), '', tester.widget<ReferenceChip>(find.byType(ReferenceChip)).surroundingStyle),
    ]))))));
    expect(doubled, closeTo(2 * tester.getRect(find.byType(ReferenceChip)).height, 1.0));
  }, textScale: 2.0);

  testWidgets('leaves a gap to the chip on the next line', (tester) => api.run(() async {
        const line = TextStyle(fontSize: 17.0, height: 1.4);
        await tester.pumpWidget(MaterialApp(home: Scaffold(body: Text.rich(TextSpan(style: line, children: [
          referenceChipSpan((kind: ReferenceKind.task, id: alpha), '#VIC-42', line),
          referenceChipSpan((kind: ReferenceKind.session, id: session), '#fix', line),
        ])))));
        await tester.pumpAndSettle();
        expect(tester.getRect(find.byType(ReferenceChip).first).height, lessThan(17.0 * 1.4 - 3.0));
      }));

  messageTest('is copied with the sentence around it', 'Filed [#VIC-42](/dashboard/tasks/$alpha) just now.', (tester) async {
    final gesture = await tester.startGesture(tester.getTopLeft(find.textContaining('just now', findRichText: true)) + const Offset(4.0, 10.0), kind: PointerDeviceKind.touch);
    await tester.pump(const Duration(milliseconds: 600));
    await gesture.up();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Select all'));
    await tester.pumpAndSettle();
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String;
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await tester.tap(find.text('Copy'));
    await tester.pumpAndSettle();
    expect(copied, 'Filed VIC-42 Alpha just now.');
  });
}
