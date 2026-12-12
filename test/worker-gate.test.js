import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldStartWorkerReplyLoop } from '../src/worker-gate.js';

const base = { workerUrl: 'https://worker.example', workerToken: 'token', workerReplyLoopEnabled: true };

test('worker reply loop starts when it is enabled and the worker is configured', () => {
  assert.equal(shouldStartWorkerReplyLoop(base), true);
});

test('WORKER_REPLY_LOOP=off keeps the worker reply loop off even with a configured worker', () => {
  assert.equal(shouldStartWorkerReplyLoop({ ...base, workerReplyLoopEnabled: false }), false);
});

test('no worker url or token means nothing to poll', () => {
  assert.equal(shouldStartWorkerReplyLoop({ ...base, workerUrl: '' }), false);
  assert.equal(shouldStartWorkerReplyLoop({ ...base, workerToken: '' }), false);
});

test('a missing config never starts the loop', () => {
  assert.equal(shouldStartWorkerReplyLoop(undefined), false);
});
