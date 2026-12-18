// What `#` references do to the new-session composer: the first message it
// sends, and which task the new session is filed under.

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/composer_references.dart';
import 'package:vicoa/pages/new_session/new_session_model.dart';

const _task1 = '44444444-4444-4444-8444-444444444441';
const _task2 = '44444444-4444-4444-8444-444444444442';
const _session1 = '55555555-5555-4555-8555-555555555551';
const _taskLink = '[#LIG-1](/dashboard/tasks/$_task1)';
const _sessionLink = '[#slow-invoice-search](/dashboard/sessions/$_session1)';

const _taskRef = ComposerReference(
  kind: 'task',
  id: _task1,
  token: 'LIG-1',
  label: 'Fix flaky checkout test',
  context: 'Task LIG-1: Fix flaky checkout test',
);

const _sessionRef = ComposerReference(
  kind: 'session',
  id: _session1,
  token: 'slow-invoice-search',
  label: 'Investigate slow invoice search',
  context: 'Session "Investigate slow invoice search"',
);

const _block = 'Referenced with # in Vicoa:';

void main() {
  test('appends the referenced blocks below the typed prompt', () {
    final model = NewSessionModel()
      ..pendingReferences = [_taskRef, _sessionRef];
    model.promptController.setMarkdown('look at $_taskLink and $_sessionLink');

    expect(
      model.composeFirstMessage(),
      'look at $_taskLink and $_sessionLink\n\n---\n$_block\n\n'
      '${_taskRef.context}\n\n${_sessionRef.context}',
    );
  });

  test('a deleted chip drops its block', () {
    final model = NewSessionModel()..pendingReferences = [_taskRef];
    model.promptController.setMarkdown('nothing referenced any more');

    expect(model.composeFirstMessage(), 'nothing referenced any more');
    expect(model.referencedTaskIdsForStart, isEmpty);
  });

  test('a referenced task is only noted, never filed under', () {
    final model = NewSessionModel()
      ..pendingReferences = [_sessionRef, _taskRef];
    model.promptController.setMarkdown('$_sessionLink then $_taskLink');

    expect(model.linkTaskId, isNull);
    expect(model.referencedTaskIdsForStart, [_task1]);
  });

  test('the seeding task wins, and a # to it is not repeated', () {
    final model = NewSessionModel(seedTaskId: _task1)
      ..pendingReferences = [_taskRef];
    model.promptController.setMarkdown('Fix flaky checkout test\n\nsee $_taskLink');

    expect(model.linkTaskId, _task1);
    expect(model.referencedTaskIdsForStart, isEmpty);
    expect(model.composeFirstMessage(), isNot(contains(_block)));
  });

  test('a seeded session still carries other references', () {
    const other = ComposerReference(
      kind: 'task',
      id: _task2,
      token: 'LIG-2',
      label: 'Add CSV export',
      context: 'Task LIG-2: Add CSV export',
    );
    final model = NewSessionModel(seedTaskId: _task1)
      ..pendingReferences = [other];
    model.promptController.setMarkdown('also [#LIG-2](/dashboard/tasks/$_task2)');

    expect(model.linkTaskId, _task1);
    expect(model.referencedTaskIdsForStart, [_task2]);
    expect(model.composeFirstMessage(), contains(other.context));
  });
}
