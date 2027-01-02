// Execute the real page script against a small DOM/storage stub and a fake
// Nexon API. No API key or network access is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const utils = require('../mabi-utils.js');

function makeApp(storage = new Map()) {
  class Element {
    constructor(id = '') {
      this.id = id; this.dataset = {}; this.children = []; this.value = '';
      this.innerHTML = ''; this.textContent = ''; this.hidden = false;
      this.classList = { toggle() {}, add() {}, remove() {}, contains() { return false; } };
    }
    setAttribute() {}
    querySelectorAll() { return []; }
    querySelector() { return null; }
    focus() {}
    scrollIntoView() {}
  }
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element(id));
    return elements.get(id);
  };
  element('tb').children = [0, 1, 5, 6, 7, 2, 8, 3, 4, 9].map(i => {
    const item = new Element(); item.children = [element('t' + i)]; return item;
  });
  element('life').querySelectorAll = () => [0, 1].flatMap(i => [-1, 1].map(d => {
    const e = new Element(); e.dataset = { person: String(i), delta: String(d) }; return e;
  }));
  const doc = {
    getElementById: element, querySelectorAll: () => [],
    querySelector: () => new Element(), body: new Element(),
    addEventListener() {}, createElement: () => new Element()
  };
  const localStorage = {
    getItem: k => storage.has(k) ? storage.get(k) : null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  };
  const calls = [], discordCalls = [];
  const discord = { name: '알바 시세', messages: new Map() };
  let fail = false;
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url);
    if (u.origin === 'https://discord.com') {
      discordCalls.push({ method: options.method, path: u.pathname });
      const id = u.pathname.match(/\/messages\/(\d+)$/)?.[1];
      const body = options.body ? JSON.parse(options.body) : {};
      if (id && options.method === 'GET') return Response.json(discord.messages.get(id) || {});
      if (id && options.method === 'PATCH') {
        const message = { id, ...body }; discord.messages.set(id, message);
        return Response.json(message);
      }
      if (options.method === 'POST') {
        const id = String(100000000000000000n + BigInt(discord.messages.size + 1));
        const message = { id, ...body }; discord.messages.set(id, message);
        return Response.json(message);
      }
      if (options.method === 'PATCH' && body.name) discord.name = body.name;
      return Response.json({ name: discord.name });
    }
    assert.equal(u.origin, 'https://open.api.nexon.com');
    calls.push(u.pathname + u.search);
    if (fail) return new Response('{}', { status: 503 });
    if (u.pathname.endsWith('/history')) return Response.json({ auction_history: [] });
    if (u.pathname.endsWith('/keyword-search')) return Response.json({ auction_item: [] });
    if (u.pathname.includes('/npcshop/')) return Response.json({});
    const name = u.searchParams.get('item_name');
    return Response.json({ auction_item: name ? [{ item_name: name, item_count: 3,
      auction_price_per_unit: 1000, item_option: [] }] : [] });
  };
  const context = vm.createContext({
    document: doc, localStorage, URL, URLSearchParams, TextEncoder, TextDecoder,
    AbortController, console, fetch: fetchImpl, addEventListener() {}, scrollTo() {},
    setInterval() { return 0; }, setTimeout() { return 0; }, clearTimeout() {},
    MabiUtils: { ...utils, createApiClient: opts => utils.createApiClient({
      ...opts, fetchImpl, intervalMs: 0, sleep: async () => {}
    }) }
  });
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const match = html.match(/\n<script>\{\n([\s\S]*?)<\/script>/);
  assert.ok(match, 'main page script exists');
  const script = '{\n' + match[1].replace(/\n\}\s*$/, '') + '\n' +
    'globalThis.appTest={open(tab){S.tab=tab;draw()},refresh:runRefresh,' +
    'state(){return S},craft(key){$(\'mk\').onclick({target:{closest:()=>({dataset:{f:key+\'|0\'}})}})},' +
    'exclude(name){$(\'bt\').onclick({target:{dataset:{n:name},closest:()=>null}})},' +
    'life(person,delta){$(\'life\').onclick({target:{closest:()=>({dataset:{person,delta}})}})},' +
    'firstMaterial(){return jobs(shown())[0][1][0].m[0][0]},' +
    'progress(){return {off:S.off,pn:S.pn,mk,q,SV,made:made()}},' +
    'setHook(){me=\'테스트\';hook=\'https://discord.com/api/webhooks/123456789012345678/TEST_TOKEN\'},push};\n}';
  vm.runInContext(script, context, { filename: 'index.html' });
  return { app: context.appTest, storage, calls, discord, discordCalls, element, fail: value => { fail = value; } };
}

test('real page reuses barter prices in jobs, and failed refresh leaves saved prices intact', async () => {
  const storage = new Map([['alba.k', JSON.stringify('offline-test-key')]]);
  const a = makeApp(storage);
  a.app.open(1);
  await a.app.refresh(false);
  assert.ok(storage.has('alba.b'), a.element('st').textContent);
  const first = a.calls.slice();
  assert.ok(first.length >= 100);
  a.app.open(0);
  await a.app.refresh(false);
  assert.ok(storage.has('alba.p'), a.element('st').textContent);
  assert.ok(a.calls.length - first.length < 82);
  assert.equal(new Set(a.calls).size, a.calls.length, 'no duplicate API requests');
  const old = storage.get('alba.p');
  a.fail(true);
  await a.app.refresh(true);
  assert.equal(storage.get('alba.p'), old);
  assert.match(a.element('st').textContent, /기존 시세는 유지/);
  a.fail(false);
  const before = a.calls.length;
  await a.app.refresh(true);
  assert.ok(a.calls.length > before);
  assert.notEqual(storage.get('alba.p'), old);
});

test('existing barter exclusions and crafting progress survive reload; life is separate', () => {
  const a = makeApp();
  a.app.open(1);
  a.app.exclude('화산 머드팩');
  assert.ok(JSON.parse(a.storage.get('alba.s')).off.includes('화산 머드팩'));
  a.app.open(5);
  const material = a.app.firstMaterial();
  a.app.craft(material);
  assert.ok(JSON.parse(a.storage.get('alba.q')).length > 0);
  const before = a.storage.get('alba.q');
  a.app.open(9);
  a.app.life('0', '1');
  a.app.life('1', '1');
  assert.equal(a.element('life-count-0').textContent, '1 / 20');
  assert.equal(a.element('life-count-1').textContent, '1 / 20');
  const b = makeApp(a.storage);
  b.app.open(5);
  assert.equal(b.storage.get('alba.q'), before);
  b.app.open(1);
  assert.ok(JSON.parse(b.storage.get('alba.s')).off.includes('화산 머드팩'));
  b.app.open(9);
  assert.equal(b.element('life-count-0').textContent, '1 / 20');
});

test('existing Discord price payload remains readable and is updated in place', async () => {
  const a = makeApp(new Map([['alba.k', JSON.stringify('offline-test-key')]]));
  a.app.setHook();
  await a.app.refresh(false);
  assert.ok(a.discordCalls.some(x => x.method === 'POST'));
  assert.equal(a.discord.messages.size, 1);
  const first = [...a.discord.messages.values()][0];
  assert.ok(first.embeds[0].url.includes('#v1_'));
  await a.app.push();
  assert.equal(a.discord.messages.size, 1);
  assert.ok(a.discordCalls.some(x => x.method === 'PATCH' && x.path.includes('/messages/')));
});

test('pre-existing barter plan, manual prices and queued craft marks survive upgrade', async () => {
  const t = Date.now();
  const saved = {
    'alba.k': JSON.stringify('offline-test-key'),
    'alba.s': JSON.stringify({ tab: 1, off: ['화산 머드팩'], pn: { '페라': { '마그마 스톤': 2 } } }),
    'alba.m': JSON.stringify({ t, e: 0, p: 2, l: [], x: { '동판': [['나', t], null] } }),
    'alba.q': JSON.stringify([{ i: 'abcde', t: t + 1, k: '+', n: '동판', z: 1, w: '누나' }]),
    'alba.v': JSON.stringify({ '호박 보석 조각': [123456, Math.floor(t / 1000), '누나'] })
  };
  const storage = new Map(Object.entries(saved));
  const a = makeApp(storage);
  a.app.open(5);
  const p = JSON.parse(JSON.stringify(a.app.progress()));
  assert.deepEqual(p.off, ['화산 머드팩']);
  assert.deepEqual(p.pn, { '페라': { '마그마 스톤': 2 } });
  assert.equal(p.made.x['동판'][1][0], '누나');
  assert.deepEqual(p.SV['호박 보석 조각'], [123456, Math.floor(t / 1000), '누나']);
  a.app.open(0);
  await a.app.refresh(false);
  for (const k of ['alba.m', 'alba.q', 'alba.v']) assert.equal(storage.get(k), saved[k]);
  const reloaded = makeApp(storage);
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.app.progress().off)), p.off);
});

test('the inline browser helper is present, current and usable without a network request', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const source = fs.readFileSync(path.join(root, 'mabi-utils.js'), 'utf8');
  const embedded = html.match(/<script id="mabi-utils-inline">\n([\s\S]*?)<\/script>/);
  assert.ok(embedded, 'inline helper exists');
  assert.equal(embedded[1], source, 'regenerate the inline helper after editing its source');
  const browser = vm.createContext({});
  browser.window = browser;
  // A page can also have a CommonJS shim; the browser global must still exist.
  browser.module = { exports: {} };
  vm.runInContext(embedded[1], browser);
  assert.equal(typeof browser.MabiUtils.lifeWeek, 'function');
  assert.equal(browser.MabiUtils.lifeWeek(Date.parse('2027-01-07T07:00:00+09:00')).key, '2027-01-07');
});
