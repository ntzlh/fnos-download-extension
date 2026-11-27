import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';

import { startMockFnOs } from './mock-server.mjs';
import { FnosClient } from '../src/fnos/client.js';
import { rsaEncryptPkcs1 } from '../src/fnos/rsa.js';
import {
  addUri,
  getDefaultSaveDir,
  listDirectory,
  queryTasks,
  taskAction,
} from '../src/fnos/api.js';
import { FnosApiError, TwoFactorRequiredError } from '../src/fnos/errors.js';

let mock;
let baseUrl;

before(async () => {
  mock = await startMockFnOs();
  baseUrl = `ws://127.0.0.1:${mock.port}/websocket?type=main`;
});

after(async () => {
  await mock.close();
});

function newClient(url = baseUrl) {
  return new FnosClient({ url, deviceId: 'test-device' });
}

async function loggedInClient() {
  const client = newClient();
  const session = await client.loginWithPassword({ username: 'admin', password: 'secret123' });
  return { client, session };
}

test('RSA PKCS#1 v1.5 encryption round-trips through OpenSSL', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  for (const message of ['a'.repeat(32), 'hello fnOS 飞牛', 'x'.repeat(200)]) {
    const ciphertext = rsaEncryptPkcs1(publicKey, message);
    assert.equal(ciphertext.length, 256);
    const plaintext = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(ciphertext),
    );
    assert.equal(plaintext.toString('utf8'), message);
  }
});

test('rejects messages that are too long for PKCS#1 v1.5', () => {
  const { publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  assert.throws(() => rsaEncryptPkcs1(publicKey, 'x'.repeat(246)), /too long/i);
});

test('logs in, adds a URI and reads tasks through the signed protocol', async () => {
  const { client, session } = await loggedInClient();
  try {
    assert.equal(client.isOpen, true);
    assert.equal(client.isLoggedIn, true);
    assert.equal(session.uid, 1000);
    assert.ok(session.secret);

    const dir = await getDefaultSaveDir(client);
    assert.equal(dir, '/vol1/1000/downloads');

    const added = await addUri(client, 'magnet:?xt=urn:btih:ABC123&dn=Ubuntu', dir);
    assert.equal(added.result, 'succ');
    assert.deepEqual(mock.state.addUrisCalls.at(-1), {
      uris: ['magnet:?xt=urn:btih:ABC123&dn=Ubuntu'],
      outputDir: '/vol1/1000/downloads',
    });

    const { tasks, unrecognized } = await queryTasks(client);
    assert.equal(unrecognized, false);
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].name, 'Ubuntu 24.04.iso');
    assert.equal(tasks[0].stateKey, 'downloading');
    assert.equal(Math.round(tasks[0].progress), 42);
    assert.equal(tasks[1].stateKey, 'done');

    const folders = await listDirectory(client, '/vol1/1000/downloads');
    assert.deepEqual(
      folders.map((folder) => folder.name),
      ['movies', 'music'],
    );

    await taskAction(client, 'pause', 42);
    assert.deepEqual(mock.state.lastAction, {
      req: 'appcgi.downloadcenter.task.pause',
      ids: [42],
    });
  } finally {
    client.close();
  }
});

test('normalises the output directory before sending', async () => {
  const { client } = await loggedInClient();
  try {
    await addUri(client, 'https://example.com/file.iso', 'vol1/1000/downloads/');
    assert.equal(mock.state.addUrisCalls.at(-1).outputDir, '/vol1/1000/downloads');
  } finally {
    client.close();
  }
});

test('surfaces a missing output directory as a friendly error', async () => {
  const { client } = await loggedInClient();
  try {
    await assert.rejects(
      () => addUri(client, 'https://example.com/a.iso', ''),
      (error) => {
        assert.ok(error instanceof FnosApiError);
        assert.equal(error.errno, 100010002);
        assert.match(error.message, /保存目录/);
        return true;
      },
    );
  } finally {
    client.close();
  }
});

test('wrong password maps to a readable error', async () => {
  const client = newClient();
  try {
    await assert.rejects(
      () => client.loginWithPassword({ username: 'admin', password: 'nope' }),
      (error) => {
        assert.ok(error instanceof FnosApiError);
        assert.equal(error.errno, 131072);
        assert.match(error.message, /用户名或密码错误/);
        return true;
      },
    );
  } finally {
    client.close();
  }
});

test('restores a session with a stored token and secret', async () => {
  const first = await loggedInClient();
  const { token, longToken, secret } = first.session;
  first.client.close();

  const client = newClient();
  try {
    const restored = await client.loginWithToken({ token, longToken, secret });
    assert.equal(restored, true);
    const { tasks } = await queryTasks(client);
    assert.equal(tasks.length, 2);
  } finally {
    client.close();
  }
});

test('falls back to the long token when the short token expired', async () => {
  const first = await loggedInClient();
  const { longToken, secret } = first.session;
  first.client.close();

  const client = newClient();
  try {
    const restored = await client.loginWithToken({ token: 'expired', longToken, secret });
    assert.equal(restored, true);
    assert.ok(mock.state.requests.some((frame) => frame.includes('"user.tokenLogin"')));
  } finally {
    client.close();
  }
});

test('detects two-factor protected accounts', async () => {
  const client = newClient();
  try {
    await assert.rejects(
      () => client.loginWithPassword({ username: '2fa', password: 'whatever' }),
      (error) => {
        assert.ok(error instanceof TwoFactorRequiredError);
        return true;
      },
    );
  } finally {
    client.close();
  }
});
