import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';

import { startMockFnOs } from './mock-server.mjs';

/* ---------------------------------------------------------- chrome API stub --- */

function createStorageArea() {
  const data = new Map();
  return {
    data,
    async get(keys) {
      if (keys == null) return Object.fromEntries(data);
      if (typeof keys === 'string') {
        return data.has(keys) ? { [keys]: data.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const key of keys) if (data.has(key)) out[key] = data.get(key);
        return out;
      }
      const out = {};
      for (const [key, fallback] of Object.entries(keys)) {
        out[key] = data.has(key) ? data.get(key) : fallback;
      }
      return out;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key);
    },
  };
}

function createChromeStub() {
  const local = createStorageArea();
  const session = createStorageArea();
  const listeners = [];
  return {
    local,
    session,
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onSuspend: { addListener() {} },
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        },
      },
      openOptionsPage: async () => {},
      getURL: (path) => `chrome-extension://test/${path}`,
      getManifest: () => ({ version: '1.0.0' }),
      lastError: null,
    },
    contextMenus: {
      create() {},
      async removeAll() {},
      onClicked: { addListener() {} },
    },
    notifications: {
      async create() {},
    },
    action: {
      async setBadgeText() {},
      async setBadgeBackgroundColor() {},
    },
    tabs: {
      async create() {},
      async query() {
        return [];
      },
    },
    storage: { local, session },
    __listeners: listeners,
  };
}

let mock;
let background;

before(async () => {
  mock = await startMockFnOs();
  globalThis.chrome = createChromeStub();
  background = await import('../src/background.js');
});

after(async () => {
  await background.handleMessage({ type: 'settings:clear-auth' }).catch(() => {});
  await mock.close();
});

test('saves settings and logs in, preserving the password location', async () => {
  const result = await background.handleMessage({
    type: 'settings:save',
    patch: {
      host: '127.0.0.1',
      port: mock.port,
      scheme: 'http',
      username: 'admin',
      password: 'secret123',
      rememberPassword: true,
      saveDir: '/vol1/1000/downloads/',
    },
  });

  assert.equal(result.settings.host, '127.0.0.1');
  assert.equal(result.settings.saveDir, '/vol1/1000/downloads');
  assert.equal(result.hasPassword, true);
  assert.equal(result.settings.password, undefined, 'password must not be merged into settings');
  assert.equal(globalThis.chrome.local.data.get('password'), 'secret123');
  assert.equal(globalThis.chrome.session.data.has('password'), false);
});

test('sends a magnet link through the background message flow', async () => {
  const result = await background.handleMessage({
    type: 'download:add',
    url: 'magnet:?xt=urn:btih:DEADBEEF&dn=Test',
    dir: '/vol1/1000/downloads',
  });
  assert.equal(result.dir, '/vol1/1000/downloads');
  assert.deepEqual(mock.state.addUrisCalls.at(-1), {
    uris: ['magnet:?xt=urn:btih:DEADBEEF&dn=Test'],
    outputDir: '/vol1/1000/downloads',
  });
});

test('lists tasks and reports the server info', async () => {
  const tasks = await background.handleMessage({ type: 'download:tasks' });
  assert.equal(tasks.tasks.length, 2);
  assert.equal(tasks.tasks[0].name, 'Ubuntu 24.04.iso');

  const info = await background.handleMessage({ type: 'settings:test' });
  assert.equal(info.hostName, 'MockFnOS');
  assert.equal(info.defaultDir, '/vol1/1000/downloads');
  assert.deepEqual(info.storage.map((s) => s.id), [1]);
});

test('browses directories', async () => {
  const roots = await background.handleMessage({ type: 'fs:roots' });
  assert.deepEqual(roots.roots, ['/vol1/1000']);
  const entries = await background.handleMessage({ type: 'fs:list', path: '/vol1/1000/downloads' });
  assert.deepEqual(entries.map((entry) => entry.name), ['movies', 'music']);
});

test('redacts secrets from diagnostic logs', async () => {
  await background.handleMessage({ type: 'download:tasks' });
  const { logs } = await background.handleMessage({ type: 'logs:get' });
  assert.ok(logs.length > 0);
  const text = logs.map((entry) => entry.text).join('\n');
  assert.ok(!text.includes('secret123'), 'password must not leak into logs');
  assert.ok(!/"secret":"[^"]{8,}"/.test(text), 'login secret must be redacted');
});

test('changing the host clears stored auth', async () => {
  const before = await background.handleMessage({ type: 'settings:get' });
  assert.equal(before.hasAuth, true);
  await background.handleMessage({
    type: 'settings:save',
    patch: { host: '192.168.1.99' },
  });
  const afterChange = await background.handleMessage({ type: 'settings:get' });
  assert.equal(afterChange.hasAuth, false);
});

test('rejects unsupported URLs', async () => {
  await assert.rejects(
    () => background.handleMessage({ type: 'download:add', url: 'javascript:alert(1)' }),
    /不支持的链接/,
  );
});
