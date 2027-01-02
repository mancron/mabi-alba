const test = require('node:test');
const assert = require('node:assert/strict');
const { createApiClient, lifeWeek, lifeCounts, changeLife } = require('../mabi-utils.js');

function response(status, body, retryAfter = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => name.toLowerCase() === 'retry-after' ? retryAfter : null },
    json: async () => body
  };
}

function clock() {
  let time = 0;
  const sleeps = [];
  return {
    now: () => time,
    sleep: async ms => { sleeps.push(ms); time += ms; },
    advance: ms => { time += ms; },
    sleeps
  };
}

test('10-minute cache, force refresh, expiry and in-flight deduplication', async () => {
  const c = clock();
  const api = createApiClient({ ...c, intervalMs: 0 });
  let calls = 0;
  const load = async () => ({ n: ++calls });
  const [a, b] = await Promise.all([api.memo('same', load), api.memo('same', load)]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  c.advance(599999);
  assert.equal((await api.memo('same', load)).n, 1);
  assert.equal((await api.memo('same', load, true)).n, 2);
  c.advance(600000);
  assert.equal((await api.memo('same', load)).n, 3);
});

test('empty successes are cached, errors are not', async () => {
  const api = createApiClient({ intervalMs: 0 });
  let calls = 0;
  const empty = async () => { calls++; return []; };
  assert.deepEqual(await api.memo('empty', empty), []);
  assert.deepEqual(await api.memo('empty', empty), []);
  assert.equal(calls, 1);
  await assert.rejects(api.memo('failed', async () => { throw Error('failed'); }));
  assert.equal((await api.memo('failed', async () => 42)), 42);
});

test('limits starts across concurrent requests and sends key only in header', async () => {
  const c = clock(), starts = [];
  const api = createApiClient({
    ...c, key: 'test-key', intervalMs: 550,
    fetchImpl: async (url, opts) => {
      starts.push(c.now());
      assert.ok(url.startsWith('https://open.api.nexon.com/mabinogi/v1/'));
      assert.ok(!url.includes('test-key'));
      assert.equal(opts.headers['x-nxopen-api-key'], 'test-key');
      assert.equal(opts.redirect, 'error');
      return response(200, { auction_item: [] });
    }
  });
  await Promise.all([api.get('auction/list?a=1'), api.get('auction/list?a=2'), api.get('auction/list?a=3')]);
  assert.deepEqual(starts, [0, 550, 1100]);
  await assert.rejects(api.get('https://example.com/'), e => e.code === 'INVALID_URL');
  assert.equal(starts.length, 3);
});

test('retries transient errors, honours Retry-After, counts every attempt', async () => {
  const c = clock();
  let calls = 0, attempts = 0;
  const api = createApiClient({
    ...c, intervalMs: 0, onAttempt: () => attempts++,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return response(429, { error: { name: 'OPENAPI00007' } }, '3');
      if (calls === 2) return response(503, {});
      return response(200, { auction_item: [] });
    }
  });
  assert.deepEqual(await api.get('auction/list'), { auction_item: [] });
  assert.equal(attempts, 3);
  assert.deepEqual(c.sleeps, [3000, 2200]);
});

test('does not retry bad keys or long quota waits', async () => {
  for (const [status, body, after] of [
    [400, { error: { name: 'OPENAPI00005' } }, null],
    [429, { error: { name: 'OPENAPI00007' } }, '3600']
  ]) {
    let calls = 0;
    const api = createApiClient({
      intervalMs: 0, sleep: async () => {},
      fetchImpl: async () => { calls++; return response(status, body, after); }
    });
    await assert.rejects(api.get('auction/list'), e => e.status === status);
    assert.equal(calls, 1);
  }
});

test('timeouts are reported and malformed responses do not become empty successes', async () => {
  const api = createApiClient({
    intervalMs: 0, timeoutMs: 10, retries: 0,
    fetchImpl: async (_url, { signal }) => new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }))
  });
  await assert.rejects(api.get('auction/list'), e => e.code === 'TIMEOUT');
  const malformed = createApiClient({
    intervalMs: 0, fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw Error(); } })
  });
  await assert.rejects(malformed.get('auction/list'), e => e.code === 'INVALID_RESPONSE');
});

test('weekly boundary is Thursday 07:00 KST, independent of device zone', () => {
  const before = Date.parse('2027-01-07T06:59:59+09:00');
  const at = Date.parse('2027-01-07T07:00:00+09:00');
  assert.equal(lifeWeek(before).key, '2026-12-31');
  assert.equal(lifeWeek(at).key, '2027-01-07');
  assert.equal(lifeWeek(before).next, at);
  assert.equal(lifeWeek(at).start, at);
  assert.equal(lifeWeek(Date.parse('2027-01-03T00:00:00+09:00')).key, '2026-12-31');
});

test('weekly counters are separate, clamped and preserve earlier weeks', () => {
  const a = Date.parse('2027-01-06T12:00:00+09:00');
  const b = Date.parse('2027-01-07T07:00:00+09:00');
  let state = changeLife(null, a, 0, 1);
  state = changeLife(state, a, 1, 1);
  assert.deepEqual(lifeCounts(state, a), [1, 1]);
  assert.deepEqual(lifeCounts(state, b), [0, 0]);
  state = changeLife(state, b, 0, -1);
  assert.deepEqual(lifeCounts(state, b), [0, 0]);
  assert.deepEqual(lifeCounts(state, a), [1, 1]);
  for (let i = 0; i < 30; i++) state = changeLife(state, b, 1, 1);
  assert.deepEqual(lifeCounts(state, b), [0, 20]);
  assert.throws(() => changeLife(state, b, 3, 1));
});
