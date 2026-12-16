import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pairRpcCalls } from './rpc-calls.mjs';

const call = (socket, t, request_id, method = 'scan-commands') => ({
  t,
  socket,
  dir: 'sent',
  data: { type: 'rpc-call', request_id, method, machine_id: 'alpha', params: { socket } },
});
const result = (socket, t, request_id, value) => ({
  t,
  socket,
  dir: 'received',
  data: { type: 'rpc-result', request_id, result: value },
});

test('two sockets that both use r1 pair each call with its own answer', () => {
  const calls = pairRpcCalls([
    call(1, 100, 'r1'),
    result(1, 110, 'r1', 'first load'),
    call(2, 200, 'r1'),
    result(2, 230, 'r1', 'second load'),
  ]);
  assert.deepEqual(
    calls.map(({ t, ms, result: value }) => [t, ms, value]),
    [
      [100, 10, 'first load'],
      [200, 30, 'second load'],
    ],
  );
});

test('a call whose socket closed first is unanswered, whatever a later socket received', () => {
  const [lost, next] = pairRpcCalls([
    call(1, 100, 'r1'),
    call(2, 200, 'r1'),
    result(2, 230, 'r1', 'second load'),
  ]);
  assert.equal(lost.ms, null);
  assert.equal(lost.result, undefined);
  assert.equal(lost.error, undefined);
  assert.equal(next.result, 'second load');
});

test('a call never takes the answer an earlier socket received', () => {
  const [, unanswered] = pairRpcCalls([
    call(1, 100, 'r1'),
    result(1, 110, 'r1', 'first load'),
    call(2, 200, 'r1'),
  ]);
  assert.equal(unanswered.ms, null);
  assert.equal(unanswered.result, undefined);
});

test('an rpc-error keeps its code', () => {
  const failed = (t, request_id, code) => ({
    t,
    socket: 1,
    dir: 'received',
    data: { type: 'rpc-error', request_id, ...(code ? { code } : {}) },
  });
  const [coded, bare] = pairRpcCalls([
    call(1, 100, 'r1'),
    failed(105, 'r1', 'no_handler'),
    call(1, 110, 'r2'),
    failed(116, 'r2'),
  ]);
  assert.deepEqual([coded.ms, coded.error, coded.result], [5, 'no_handler', undefined]);
  assert.equal(bare.error, 'rpc_failed');
});

test('one method can be picked, and other frames are passed over', () => {
  const frames = [
    { t: 90, socket: 1, dir: 'received', data: 'ping' },
    { t: 95, socket: 1, dir: 'received', data: null },
    { t: 96, socket: 1, dir: 'received', data: { type: 'update', payload: {} } },
    call(1, 100, 'r1'),
    call(1, 101, 'r2', 'scan-skills'),
    result(1, 120, 'r2', 'skills'),
    result(1, 130, 'r1', 'commands'),
  ];
  assert.deepEqual(
    pairRpcCalls(frames, 'scan-skills').map(({ method, result: value }) => [method, value]),
    [['scan-skills', 'skills']],
  );
  assert.deepEqual(
    pairRpcCalls(frames).map(({ method }) => method),
    ['scan-commands', 'scan-skills'],
  );
});
