import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/run_with.dart';

var _clock = 0;

Map<String, dynamic> _message(String sender, {Map<String, dynamic>? metadata, String? id}) {
  _clock += 1;
  return {
    'id': id ?? 'm$_clock',
    'content': 'hello',
    'sender_type': sender,
    'created_at': '2026-12-27T10:00:${'$_clock'.padLeft(2, '0')}Z',
    'message_metadata': metadata,
  };
}

Map<String, dynamic> _agent() => _message('agent');
Map<String, dynamic> _user() => _message('user');
Map<String, dynamic> _ask(Map<String, dynamic> settings, {Map<String, dynamic>? queue}) => _message('user', metadata: {'run_with': settings, if (queue != null) 'queue': queue});

const _claude = RunSettings(agent: 'claude', model: 'opus', effort: 'high', mode: 'plan');
const _codex = RunSettings(agent: 'codex', model: 'gpt', effort: 'low', mode: 'readOnly');
const _nothing = RunSettings();

void main() {
  setUp(() => _clock = 0);

  group('runWithOf', () {
    test('reads what a message asks for and what that replaces', () {
      final asked = runWithOf(_ask({
        'model': 'fable',
        'replaces': {'model': 'opus'},
      }));
      expect(asked, const RunWith(asks: RunSettings(model: 'fable'), replaces: RunSettings(model: 'opus')));
    });

    test('is null when the agent it asks for could not start', () {
      expect(runWithOf(_ask({'agent': 'codex', 'failed': true})), isNull);
    });

    test('is null when there is nothing to read', () {
      final metadata = <Map<String, dynamic>?>[
        null,
        {},
        {'run_with': null},
        {'run_with': 'opus'},
        {
          'run_with': {
            'replaces': {'model': 'opus'}
          }
        },
      ];
      for (final entry in metadata) {
        expect(runWithOf(_message('user', metadata: entry)), isNull, reason: '$entry');
      }
    });
  });

  test('takesRunWith needs the runner to say so', () {
    expect(takesRunWith({'session_config': {'takes_run_with': true}}), isTrue);
    expect(takesRunWith({'session_config': {'model': 'opus'}}), isFalse);
    expect(takesRunWith({'session_config': null}), isFalse);
    expect(takesRunWith(null), isFalse);
  });

  group('runWithFor', () {
    Map<String, dynamic>? askFor(RunSettings next, {RunSettings running = _claude, RunSettings sent = _nothing}) => runWithFor(next, running: running, sent: sent)?.toJson();

    test('sends only what differs, with the value it replaces', () {
      expect(askFor(_claude.withChanges(const RunSettings(effort: 'max'))), {
        'effort': 'max',
        'replaces': {'effort': 'high'},
      });
    });

    test('counts what is already on its way', () {
      const max = RunSettings(effort: 'max');
      expect(askFor(_claude.withChanges(max), sent: max), isNull);
      expect(askFor(_claude, sent: max), {
        'effort': 'high',
        'replaces': {'effort': 'max'},
      });
    });

    test('is null when nothing differs', () => expect(askFor(_claude), isNull));

    test('leaves out an old value nobody knows', () {
      expect(askFor(_claude, running: const RunSettings(agent: 'claude', effort: 'high')), {'model': 'opus', 'replaces': <String, String>{}});
    });

    test('sends all settings of another agent, and all it replaces', () {
      expect(askFor(_codex), {..._codex.toJson(), 'replaces': _claude.toJson()});
    });

    test('leaves the model and the effort to an agent that picks its own', () {
      expect(askFor(const RunSettings(agent: 'opencode', model: 'default', effort: '', mode: 'build')), {'agent': 'opencode', 'mode': 'build', 'replaces': _claude.toJson()});
    });

    test('asks for the agent again while it is on its way', () {
      expect(askFor(_codex, sent: _codex), {..._codex.toJson(), 'replaces': _claude.toJson()});
    });

    test('goes back to the running agent while another is on its way', () {
      expect(askFor(_claude, sent: _codex), {..._claude.toJson(), 'replaces': _codex.toJson()});
    });
  });

  group('settingsOnTheirWay', () {
    test('counts a sent message until the agent answers it', () {
      final before = _agent();
      final sent = _ask({'model': 'fable'});
      expect(settingsOnTheirWay([before, sent]), const RunSettings(model: 'fable'));
      expect(settingsOnTheirWay([sent, _agent()]), _nothing);
    });

    test('counts waiting messages while a turn runs, the last one winning', () {
      final messages = [
        _user(),
        _ask({'model': 'fable', 'effort': 'high'}, queue: {'status': 'queued'}),
        _ask({'effort': 'max'}, queue: {'status': 'queued'}),
        _agent(),
      ];
      expect(settingsOnTheirWay(messages), const RunSettings(model: 'fable', effort: 'max'));
    });

    test('ignores a cancelled message', () {
      expect(settingsOnTheirWay([_ask({'model': 'fable'}, queue: {'status': 'cancelled'})]), _nothing);
    });

    test('keeps the change of a steered message until the next turn has been answered', () {
      final turn = [
        _user(),
        _agent(),
        _ask({'model': 'fable'}, queue: {'status': 'consumed', 'steered': true}),
        _agent(),
      ];
      expect(settingsOnTheirWay(turn), const RunSettings(model: 'fable'));
      final next = _user();
      expect(settingsOnTheirWay([...turn, next]), const RunSettings(model: 'fable'));
      expect(settingsOnTheirWay([...turn, next, _agent()]), _nothing);
    });

    test('goes by when the agent took a message, not when it was written', () {
      final queued = _ask({'model': 'fable'}, queue: {'status': 'consumed', 'consumed_at': '2026-12-27T10:00:30Z'});
      expect(settingsOnTheirWay([queued, _agent()]), const RunSettings(model: 'fable'));
    });

    test('counts a message that is still being sent whatever the clocks say', () {
      final sending = {..._ask({'model': 'fable'}), '_optimistic': true};
      expect(settingsOnTheirWay([sending, _agent()]), const RunSettings(model: 'fable'));
    });

    test('to another agent are only what the message that switches says', () {
      final toCodex = {'agent': 'codex', 'model': 'gpt', 'replaces': {'agent': 'claude', 'model': 'opus', 'effort': 'high'}};
      final messages = [
        _ask({'model': 'fable', 'effort': 'max'}, queue: {'status': 'queued'}),
        _ask(toCodex, queue: {'status': 'queued'}),
        _ask({'effort': 'low'}, queue: {'status': 'queued'}),
      ];
      expect(settingsOnTheirWay(messages), const RunSettings(agent: 'codex', model: 'gpt', effort: 'low'));
      expect(settingsOnTheirWay([_ask({...toCodex, 'failed': true})]), _nothing);
    });
  });

  group('agentsBefore', () {
    const claude = RunSettings(agent: 'claude', model: 'opus', mode: 'acceptEdits');
    const codex = RunSettings(agent: 'codex', model: 'gpt', mode: 'ask');
    Map<String, dynamic> toCodex({Map<String, dynamic> extra = const {}, Map<String, dynamic>? queue}) => _ask({...codex.toJson(), 'replaces': claude.toJson(), ...extra}, queue: queue);

    test('knows what each agent ran with when it was left', () {
      final left = agentsBefore([
        toCodex(),
        _agent(),
        _ask({'agent': 'claude', 'replaces': codex.toJson()})
      ]);
      expect(left.keys, ['claude', 'codex']);
      expect((left['claude']!.settings, left['claude']!.modeAfter), (claude, 'ask'));
      expect((left['codex']!.settings, left['codex']!.modeAfter), (codex, null));
    });

    test('leaves out what did not happen', () {
      expect(agentsBefore([toCodex(queue: {'status': 'cancelled'}), toCodex(extra: {'failed': true})]), isEmpty);
    });
  });

  group('pickedAfterRetrieve', () {
    const asked = RunWith(asks: RunSettings(model: 'fable', effort: 'high'), replaces: RunSettings(model: 'opus', effort: 'low'));

    test('keeps what the message asked for, under anything picked since', () {
      expect(pickedAfterRetrieve(asked, _nothing), const RunSettings(model: 'fable', effort: 'high'));
      expect(pickedAfterRetrieve(asked, const RunSettings(effort: 'max')), const RunSettings(model: 'fable', effort: 'max'));
    });

    test('gives way to another agent picked since', () {
      const picked = RunSettings(agent: 'codex', model: 'gpt');
      expect(pickedAfterRetrieve(asked, picked), picked);
    });
  });

  group('inOrderTaken', () {
    Iterable<Object?> ids(List<dynamic> messages) => inOrderTaken(messages).map((message) => (message as Map)['id']);
    Map<String, dynamic> taken(String at, String id) => _message('user', id: id, metadata: {
          'queue': {'status': 'consumed', 'consumed_at': '2026-12-27T10:00:${at}Z'}
        });

    test('puts a message that waited where the agent took it', () {
      final messages = [_message('user', id: 'first'), taken('05', 'late'), _message('agent', id: 'a'), _message('agent', id: 'b'), {..._agent(), 'id': 'c', 'created_at': '2026-12-27T10:00:09Z'}];
      expect(ids(messages), ['first', 'a', 'b', 'late', 'c']);
      expect(ids(inOrderTaken(messages)), ['first', 'a', 'b', 'late', 'c']);
    });

    test('keeps a message that is still being sent last', () {
      final messages = [taken('03', 'late'), _message('agent', id: 'a'), {..._message('user', id: 'sending'), '_optimistic': true}];
      expect(ids(messages), ['a', 'late', 'sending']);
    });

    test('leaves a chat without any alone', () {
      final messages = [_user(), _agent()];
      expect(inOrderTaken(messages), same(messages));
    });
  });

  test('sinceAgentSwitch starts at the message that brought the running agent in', () {
    final messages = [
      _user(),
      _agent(),
      _ask({..._codex.toJson(), 'replaces': _claude.toJson()}),
      _agent(),
    ];
    expect(sinceAgentSwitch(messages, 'codex'), messages.sublist(2));
    expect(sinceAgentSwitch(messages, 'claude'), messages);
  });
}
