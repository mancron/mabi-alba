(function (root, factory) {
  const api = factory();
  if (typeof window === 'object') root.MabiUtils = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis, function () {
  'use strict';

  const API_BASE = 'https://open.api.nexon.com/mabinogi/v1/';
  const MINUTE = 60000;
  const DAY = 24 * 60 * MINUTE;
  const KST = 9 * 60 * MINUTE;

  class ApiError extends Error {
    constructor(message, status = 0, code = '') {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
  }

  function retryDelay(header, now) {
    if (!header) return 0;
    if (/^\d+(?:\.\d+)?$/.test(header.trim())) return Math.ceil(Number(header) * 1000);
    const date = Date.parse(header);
    return Number.isFinite(date) ? Math.max(0, date - now()) : 0;
  }

  // Each client belongs to one key and one browser page. Keys are never cached
  // in URLs or sent anywhere except the Nexon API origin.
  function createApiClient(options = {}) {
    const key = options.key || '';
    const fetchImpl = options.fetchImpl || ((...args) => globalThis.fetch(...args));
    const now = options.now || Date.now;
    const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const onAttempt = options.onAttempt || (() => {});
    const ttlMs = options.ttlMs ?? 10 * MINUTE;
    const intervalMs = options.intervalMs ?? 550;
    const timeoutMs = options.timeoutMs ?? 12000;
    const retries = options.retries ?? 2;
    const cache = new Map();
    const inFlight = new Map();
    let weight = 0;
    let turn = Promise.resolve();
    let nextStart = 0;

    function pace() {
      const slot = turn.then(async () => {
        const delay = Math.max(0, nextStart - now());
        if (delay) await sleep(delay);
        nextStart = now() + intervalMs;
      });
      turn = slot.catch(() => {});
      return slot;
    }

    async function get(path) {
      const url = new URL(path, API_BASE);
      if (url.origin !== new URL(API_BASE).origin ||
          !url.pathname.startsWith('/mabinogi/v1/')) {
        throw new ApiError('허용되지 않은 API 주소예요.', 0, 'INVALID_URL');
      }
      for (let attempt = 0; ; attempt++) {
        await pace();
        onAttempt();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let error, retry = false, retryAfter = 0;
        try {
          const response = await fetchImpl(url.href, {
            headers: { 'x-nxopen-api-key': key },
            signal: controller.signal,
            cache: 'no-store',
            redirect: 'error'
          });
          let body;
          try { body = await response.json(); }
          catch (e) {
            if (controller.signal.aborted) throw e;
            if (response.ok) throw new ApiError('API 응답 형식을 확인할 수 없어요.', response.status, 'INVALID_RESPONSE');
          }
          if (response.ok) {
            if (!body || typeof body !== 'object') {
              throw new ApiError('API 응답 형식을 확인할 수 없어요.', response.status, 'INVALID_RESPONSE');
            }
            return body;
          }
          const code = body?.error?.name || '';
          error = new ApiError('넥슨 API 요청에 실패했어요.', response.status, code);
          retry = response.status === 429 || response.status >= 500 ||
            code === 'OPENAPI00009' || code === 'OPENAPI00010';
          retryAfter = retryDelay(response.headers?.get?.('Retry-After'), now);
        } catch (e) {
          if (e instanceof ApiError) throw e;
          error = new ApiError(controller.signal.aborted ? 'API 응답 시간이 초과됐어요.' : 'API 연결에 실패했어요.', 0,
            controller.signal.aborted ? 'TIMEOUT' : 'NETWORK');
          retry = true;
        } finally {
          clearTimeout(timer);
        }
        // Do not retry earlier than the server asks, or wait indefinitely
        // when the daily quota is exhausted.
        const delay = Math.max(retryAfter, 1100 * Math.pow(2, attempt));
        if (!retry || attempt >= retries || delay > 10000) throw error;
        await sleep(delay);
      }
    }

    function remove(id) {
      const entry = cache.get(id);
      if (entry) { weight -= entry.weight; cache.delete(id); }
    }

    async function memo(id, loader, force = false) {
      if (inFlight.has(id)) return inFlight.get(id);
      const hit = cache.get(id);
      if (!force && hit && now() - hit.at < ttlMs) {
        cache.delete(id);
        cache.set(id, hit);
        return hit.value;
      }
      if (hit) remove(id);
      const work = Promise.resolve().then(loader).then(value => {
        const size = Array.isArray(value) ? Math.max(1, value.length) : 1;
        if (size <= 16000) {
          cache.set(id, { value, at: now(), weight: size });
          weight += size;
          while (cache.size > 300 || weight > 16000) remove(cache.keys().next().value);
        }
        return value;
      }).finally(() => inFlight.delete(id));
      inFlight.set(id, work);
      return work;
    }

    return { get, memo };
  }

  // A week starts Thursday 07:00 in Korea, regardless of the device zone.
  function lifeWeek(time = Date.now()) {
    const local = new Date(time + KST);
    const daysSinceThursday = (local.getUTCDay() + 7 - 4) % 7;
    let start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(),
      local.getUTCDate() - daysSinceThursday, 7) - KST;
    if (time < start) start -= 7 * DAY;
    return { key: new Date(start + KST).toISOString().slice(0, 10), start, next: start + 7 * DAY };
  }

  function lifeCounts(state, time = Date.now()) {
    const values = state?.weeks?.[lifeWeek(time).key];
    return [0, 1].map(i => Number.isInteger(values?.[i]) ? Math.max(0, Math.min(20, values[i])) : 0);
  }

  function changeLife(state, time, person, delta) {
    if (![0, 1].includes(person) || ![-1, 1].includes(delta)) throw new Error('Invalid counter change');
    const weeks = state?.weeks && typeof state.weeks === 'object' && !Array.isArray(state.weeks)
      ? { ...state.weeks } : {};
    const counts = lifeCounts(state, time);
    counts[person] = Math.max(0, Math.min(20, counts[person] + delta));
    weeks[lifeWeek(time).key] = counts;
    return { version: 1, weeks };
  }

  return { ApiError, createApiClient, lifeWeek, lifeCounts, changeLife };
});
