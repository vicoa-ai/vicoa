import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/session_liveness.dart';
import 'package:vicoa/pages/usage/global_usage_source.dart';

import 'usage_fixtures.dart';

void main() {
  late FakeDaemons daemons;
  late DateTime now;
  DateTime? listsFrozenAt;
  late GlobalUsageSource usage;

  setUp(() {
    daemons = FakeDaemons()..answers['alpha:claude'] = answer({'session': 20});
    now = DateTime.utc(2026, 8, 1, 12);
    listsFrozenAt = null;
    usage = GlobalUsageSource(call: daemons.call, now: () => now, asOf: () => listsFrozenAt ?? now);
  });
  tearDown(() => usage.dispose());

  Map<String, dynamic> online(String id, {List<String> agents = const ['claude']}) => machine(id, agents: agents, heartbeat: now);

  void pass(Duration time) {
    now = now.add(time);
    usage.setMachines([online('alpha')]);
  }

  double? session() => usage.groups.isEmpty ? null : usage.groups.single.accounts.single.windows.single.usedPct;

  test('asks nothing until a reader is mounted, then at once', () async {
    usage.setMachines([online('alpha')]);
    usage.refreshNow();
    await pumpEventQueue();
    expect(daemons.asked, isEmpty);

    usage.addReader();
    await pumpEventQueue();
    expect(daemons.asked, ['alpha:claude']);
    expect(session(), 20);
  });

  test('asks nothing once the last reader is gone', () async {
    usage.setMachines([online('alpha')]);
    final leave = usage.addReader();
    final leaveToo = usage.addReader();
    await pumpEventQueue();
    leave();
    pass(const Duration(minutes: 6));
    usage.poll();
    await pumpEventQueue();
    expect(daemons.asked, hasLength(2));

    leaveToo();
    pass(const Duration(minutes: 6));
    usage
      ..poll()
      ..onReturn()
      ..refreshNow()
      ..setMachines([online('alpha'), online('beta')]);
    await pumpEventQueue();
    expect(daemons.asked, hasLength(2));
  });

  test('polls every 5 minutes, on return after 2, on refresh after 30 seconds', () async {
    usage.setMachines([online('alpha')]);
    usage.addReader();
    await pumpEventQueue();

    Future<bool> asks(Duration after, void Function() trigger) async {
      usage.refreshNow();
      await pumpEventQueue();
      pass(after);
      final before = daemons.asked.length;
      trigger();
      await pumpEventQueue();
      return daemons.asked.length > before;
    }

    expect(await asks(const Duration(minutes: 4, seconds: 59), usage.poll), isFalse);
    expect(await asks(const Duration(minutes: 5), usage.poll), isTrue);
    expect(await asks(const Duration(minutes: 1, seconds: 59), usage.onReturn), isFalse);
    expect(await asks(const Duration(minutes: 2), usage.onReturn), isTrue);
    expect(await asks(const Duration(seconds: 29), usage.refresh), isFalse);
    expect(await asks(const Duration(seconds: 30), usage.refresh), isTrue);
    expect(await asks(Duration.zero, usage.refreshNow), isTrue);
  });

  test('asks a machine that comes online at once, and only that one', () async {
    daemons.answers['beta:claude'] = answer({'session': 70});
    usage.setMachines([online('alpha')]);
    usage.addReader();
    await pumpEventQueue();
    daemons.asked.clear();

    usage.setMachines([online('alpha'), online('beta')]);
    await pumpEventQueue();
    expect(daemons.asked, ['beta:claude']);
    expect(usage.groups.single.accounts, hasLength(2));
  });

  test('keeps the last reading when a later fetch fails', () async {
    usage.setMachines([online('alpha')]);
    usage.addReader();
    await pumpEventQueue();
    daemons.answers.clear();
    usage.refreshNow();
    await pumpEventQueue();
    expect(daemons.asked, hasLength(2));
    expect(session(), 20);
    expect(usage.fetching, isFalse);
  });

  test('drops a machine whose heartbeat aged out, and asks again when it is back', () async {
    usage.setMachines([online('alpha')]);
    usage.addReader();
    await pumpEventQueue();

    now = now.add(const Duration(seconds: 95));
    usage.poll();
    expect(usage.groups, isEmpty);

    usage.setMachines([online('alpha')]);
    await pumpEventQueue();
    expect(daemons.asked, hasLength(2));
    expect(session(), 20);
  });

  group('back in the app after 100 seconds, with the machine list from before', () {
    setUp(() async {
      usage.setMachines([online('alpha')]);
      usage.addReader();
      await pumpEventQueue();
      daemons.answers.clear();
      listsFrozenAt = now;
      now = now.add(const Duration(seconds: 100));
      usage.onReturn();
      await pumpEventQueue();
    });

    test('keeps the numbers and asks nobody, before and after the list is refetched', () async {
      expect(session(), 20);
      listsFrozenAt = null;
      usage.setMachines([online('alpha')]);
      await pumpEventQueue();
      expect(session(), 20);
      expect(daemons.asked, hasLength(1));
    });

    test('drops a machine the refetched list shows as gone', () async {
      listsFrozenAt = null;
      usage.poll();
      expect(usage.groups, isEmpty);
    });
  });

  test('judges a heartbeat at the moment the lists were last current', () async {
    SessionLiveness.instance
      ..reset()
      ..seedFromCache(DateTime.now().subtract(const Duration(minutes: 10)));
    addTearDown(SessionLiveness.instance.reset);
    final live = GlobalUsageSource(call: daemons.call);
    addTearDown(live.dispose);
    live.setMachines([machine('alpha', heartbeat: DateTime.now().subtract(const Duration(minutes: 10, seconds: 20)))]);
    live.addReader();
    await pumpEventQueue();
    expect(daemons.asked, ['alpha:claude']);

    SessionLiveness.instance.listSynced();
    live.poll();
    expect(live.groups, isEmpty);
  });

  test('a late answer for a machine that left is dropped', () async {
    usage.setMachines([online('alpha')]);
    usage.addReader();
    usage.setMachines(const []);
    await pumpEventQueue();
    expect(usage.groups, isEmpty);
  });

  test('listeners hear of a change only after the caller returns', () async {
    var heard = 0;
    usage.addListener(() => heard += 1);
    usage.addReader();
    usage.setMachines([online('alpha')]);
    expect(heard, 0);
    await pumpEventQueue();
    expect(heard, greaterThan(0));
  });
}
