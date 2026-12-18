// `#` chips in the chat composer through the real send path and the draft
// store: what the agent receives, and what a return visit puts back.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scrollable_positioned_list/scrollable_positioned_list.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/custom_code/widgets/reference_chip_controller.dart';
import 'package:vicoa/pages/agent_chat/agent_chat_model.dart';

const _task = '0f8fad5b-d9cb-469f-a165-70867728950e';
const _link = '[#VIC-42](/dashboard/tasks/$_task)';

AgentChatModel _model() {
  final model = AgentChatModel();
  model.messageController = ReferenceChipController();
  model.itemScrollController = ItemScrollController();
  model.instanceId = 'session-1';
  model.instanceData = <String, dynamic>{'status': 'ACTIVE'};
  return model;
}

Future<String?> _sendComposer(WidgetTester tester, AgentChatModel model) async {
  late BuildContext context;
  await tester.pumpWidget(Builder(builder: (c) {
    context = c;
    return const SizedBox();
  }));
  await tester.pumpWidget(const SizedBox());
  String? content;
  await tester.runAsync(() async {
    final before = model.messages.length;
    final send = model.sendMessage(context, model.messageController.markdown);
    if (model.messages.length > before) content = model.messages.last['content'] as String?;
    await send;
  });
  return content;
}

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    FFAppState.reset();
    await FFAppState().initializePersistedState();
  });

  testWidgets('a chip goes out as its link, the details under the text and any annotations', (tester) async {
    final model = _model();
    model.messageController.setMarkdown('continue $_link please');
    model.addAnnotation('the passage');

    expect(
      await _sendComposer(tester, model),
      'continue $_link please\n\n---\n1. > the passage\n\n---\nReferenced with # in Vicoa:\n\nTask #VIC-42\nid: $_task',
    );
    expect(model.messageController.chips, isEmpty);
  });

  test('a draft keeps its chips across a return visit', () {
    final first = _model();
    first.messageController.setMarkdown('see $_link');
    first.saveDraftMessage();
    expect(FFAppState().getChatDraft('session-1'), 'see $_link');

    final back = _model();
    back.restoreDraftMessage();
    expect(back.messageController.text, 'see $kChipChar');
    expect(back.messageController.chips.single.target.id, _task);
  });
}
