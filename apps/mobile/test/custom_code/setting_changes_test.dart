import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/run_with.dart';
import 'package:vicoa/custom_code/utils/setting_changes.dart';

Map<String, dynamic> _row(String id, String sender, String content, [Map<String, dynamic>? metadata]) => {'id': id, 'content': content, 'sender_type': sender, 'message_metadata': metadata};
Map<String, dynamic> _user(String id, [String content = 'carry on', Map<String, dynamic>? metadata]) => _row(id, 'user', content, metadata);
Map<String, dynamic> _agent(String id, [String content = 'Done.']) => _row(id, 'agent', content);
Map<String, dynamic> _control(String id, String setting, String value, [String? from]) =>
    _user(id, 'Change it. ${jsonEncode({'type': 'control', 'setting': setting, 'value': value, if (from != null) 'from': from})}');
Map<String, dynamic> _mode(String id, String to, [String? from]) => _control(id, 'permission_mode', to, from);

SettingChange _change({RunSettings from = const RunSettings(), required RunSettings to}) => SettingChange(from: from, to: to);

void _expect(List<Map<String, dynamic>> messages, {Map<String, SettingChange> lines = const {}, Iterable<String> hidden = const []}) {
  final changes = readSettingChanges(messages);
  expect(changes.lines, lines);
  expect(changes.hidden, hidden.toSet());
}

void main() {
  test('draws a line above the message that asked', () {
    final asked = {
      'model': 'fable',
      'effort': 'max',
      'replaces': {'model': 'opus', 'effort': 'high'}
    };
    _expect([
      _user('1'),
      _agent('2'),
      _user('3', 'carry on', {'run_with': asked})
    ], lines: {
      '3': _change(from: const RunSettings(model: 'opus', effort: 'high'), to: const RunSettings(model: 'fable', effort: 'max'))
    });
  });

  test('replaces the older switch message and its confirmation', () {
    _expect([_control('1', 'model', 'fable', 'opus'), _agent('2', 'Model changed to fable'), _agent('3')],
        lines: {'1': _change(from: const RunSettings(model: 'opus'), to: const RunSettings(model: 'fable'))}, hidden: ['1', '2']);
  });

  test('finds the confirmation behind what the agent was saying', () {
    final messages = [_mode('1', 'plan', 'default'), _agent('2', 'Still reading.'), _agent('3', 'Permission mode changed to plan')];
    expect(readSettingChanges(messages).hidden, {'1', '3'});
  });

  test('keeps a failure, and a confirmation nobody asked for', () {
    _expect([_agent('1', 'Model changed to fable'), _control('2', 'model', 'fable'), _agent('3', 'Failed to change model. Please try again or restart the session.')],
        lines: {'2': _change(to: const RunSettings(model: 'fable'))}, hidden: ['2']);
  });

  test('keeps an agent sentence that only starts like a confirmation', () {
    expect(readSettingChanges([_control('1', 'effort', 'max'), _agent('2', 'Effort changed to max, so I will read more files.')]).hidden, {'1'});
  });

  test('makes one line of changes with nothing said between them', () {
    _expect([
      _mode('1', 'plan', 'default'),
      _agent('2', 'Permission mode changed to plan'),
      _mode('3', 'auto', 'plan'),
      _agent('4', 'Permission mode changed to auto'),
      _user('5', 'go', {
        'run_with': {
          'model': 'fable',
          'replaces': {'model': 'opus'}
        }
      }),
    ], lines: {
      '1': _change(from: const RunSettings(mode: 'default', model: 'opus'), to: const RunSettings(mode: 'auto', model: 'fable'))
    }, hidden: [
      '1',
      '2',
      '3',
      '4'
    ]);
  });

  test('draws nothing for a change that was taken back', () {
    _expect([_mode('1', 'plan', 'default'), _mode('2', 'default', 'plan')], hidden: ['1', '2']);
  });

  test('starts a new line after a message', () {
    expect(readSettingChanges([_mode('1', 'plan', 'default'), _user('2'), _mode('3', 'default', 'plan')]).lines.keys, ['1', '3']);
  });

  test('shows the change of a steered message where the next turn starts', () {
    final steered = {
      'run_with': {
        'model': 'fable',
        'replaces': {'model': 'opus'}
      },
      'queue': {'status': 'consumed', 'steered': true},
    };
    _expect([_user('1'), _user('2', 'also this', steered), _agent('3'), _user('4')], lines: {'4': _change(from: const RunSettings(model: 'opus'), to: const RunSettings(model: 'fable'))});
  });

  test('reads the agent mode as a mode', () {
    _expect([_control('1', 'agent_type', 'plan', 'build'), _agent('2', 'Agent changed to plan.')],
        lines: {'1': _change(from: const RunSettings(mode: 'build'), to: const RunSettings(mode: 'plan'))}, hidden: ['1', '2']);
  });

  group('a change of agent', () {
    const claude = RunSettings(agent: 'claude', model: 'opus', effort: 'high');
    const codex = RunSettings(agent: 'codex', model: 'gpt', effort: 'low');
    Map<String, dynamic> toCodex(String id, [Map<String, dynamic> extra = const {}]) => _user(id, 'your turn', {
          'run_with': {...codex.toJson(), 'mode': 'readOnly', 'replaces': {...claude.toJson(), 'mode': 'plan'}, ...extra}
        });
    final line = _change(from: claude, to: codex);

    test('draws one line with both agents, and says who each message is from', () {
      final changes = readSettingChanges([_user('1'), _agent('2'), toCodex('3'), _agent('4')]);
      expect(changes.lines, {'3': line});
      expect(changes.agents, {'1': 'claude', '2': 'claude', '3': 'codex', '4': 'codex'});
    });

    test('names nobody in a chat with one agent', () {
      expect(readSettingChanges([_user('1'), _agent('2')]).agents, isEmpty);
    });

    test('is drawn once when several messages ask for it', () {
      expect(readSettingChanges([toCodex('1'), toCodex('2'), _agent('3')]).lines.keys, ['1']);
    });

    test('shows what a later message changes of the new agent', () {
      expect(readSettingChanges([toCodex('1'), toCodex('2', {'effort': 'max'})]).lines['2'], _change(from: const RunSettings(effort: 'low'), to: const RunSettings(effort: 'max')));
    });

    test('does not join the line of a mode changed before it', () {
      expect(readSettingChanges([_mode('1', 'plan', 'default'), toCodex('2')]).lines, {'1': _change(from: const RunSettings(mode: 'default'), to: const RunSettings(mode: 'plan')), '2': line});
    });

    test('is not drawn when the agent could not start', () {
      final changes = readSettingChanges([toCodex('1', {'failed': true}), _agent('2', "Couldn't switch to Codex.")]);
      expect((changes.lines.length, changes.agents.length), (0, 0));
    });
  });

  test('isSettingControl is about changes of a setting only', () {
    expect(isSettingControl(_mode('1', 'plan')), isTrue);
    expect(isSettingControl(_user('1', 'Stop current task. {"type":"control","setting":"interrupt"}')), isFalse);
    expect(isSettingControl(_user('1', 'What does {"type":"control","setting":"model","value":"x"} do?')), isFalse);
  });
}
