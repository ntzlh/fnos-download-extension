/**
 * A tiny mock of the fnOS WebSocket endpoint, used to verify the extension's
 * protocol implementation without access to a real NAS.
 *
 * Run the test suite with:  cd tests && npm install && node run-tests.mjs
 */

import { createServer } from 'node:http';
import { randomBytes, createCipheriv, createDecipheriv, createHmac, generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { WebSocketServer } from 'ws';

const b64 = (buffer) => Buffer.from(buffer).toString('base64');

export function startMockFnOs({ port = 0, host = '127.0.0.1', username = 'admin', password = 'secret123' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const state = {
    // A real fnOS associates the signing secret with the account token, so a
    // token-based login on a new connection can still be verified. Keep one
    // stable secret for the lifetime of the mock.
    signKey: randomBytes(32),
    requests: [],
    addUrisCalls: [],
    tasks: [
      { id: 42, name: 'Ubuntu 24.04.iso', progress: 0.42, state: 1, size: 4_000_000_000, downloaded: 1_680_000_000, speed: 12_500_000 },
      { id: 43, name: 'Big Buck Bunny.mkv', progress: 100, state: 3, size: 700_000_000, downloaded: 700_000_000, speed: 0 },
    ],
    token: 'token-abc',
    longToken: 'long-token-abc',
  };

  const httpServer = createServer((req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' });
    res.end('WebSocket only');
  });
  const wss = new WebSocketServer({ server: httpServer, path: '/websocket' });

  wss.on('connection', (ws) => {
    let signKey = state.signKey;
    let loggedIn = false;
    let aesKey = null;
    let iv = null;

    const send = (message) => ws.send(JSON.stringify(message));

    ws.on('message', (data) => {
      const frame = data.toString('utf8');
      state.requests.push(frame);

      if (!frame.startsWith('{')) {
        const split = frame.indexOf('{');
        const signature = frame.slice(0, split);
        const json = frame.slice(split);
        if (!signKey) return send({ errno: 4224, result: 'fail' });
        const expected = createHmac('sha256', signKey).update(json).digest('base64');
        if (signature !== expected) return send({ errno: 65534, result: 'fail' });

        let body;
        try {
          body = JSON.parse(json);
        } catch {
          return send({ errno: 8192, result: 'fail' });
        }

        switch (body.req) {
          case 'user.authToken':
            if (body.token !== state.token) return send({ errno: 135168, result: 'fail', reqid: body.reqid });
            loggedIn = true;
            return send({ result: 'succ', reqid: body.reqid });
          case 'user.tokenLogin':
            if (body.token !== state.longToken) return send({ errno: 135168, result: 'fail', reqid: body.reqid });
            loggedIn = true;
            return send({ result: 'succ', token: 'token-refreshed', reqid: body.reqid });
          case 'user.logout':
            loggedIn = false;
            return send({ result: 'succ', reqid: body.reqid });
          default:
            break;
        }

        if (!loggedIn) return send({ errno: 4224, result: 'fail', reqid: body.reqid });

        switch (body.req) {
          case 'appcgi.sysinfo.getHostName':
            return send({ data: { hostName: 'MockFnOS', trimVersion: '1.2.0800' }, result: 'succ', reqid: body.reqid });
          case 'stor.getUserStorage':
            return send({ stor: [{ id: 1, fstype: 'btrfs', level: 'basic' }], uid: 1000, result: 'succ', reqid: body.reqid });
          case 'appcgi.downloadcenter.config.getDefaultSaveDir':
            return send({ dir: '/vol1/1000/downloads', result: 'succ', reqid: body.reqid });
          case 'appcgi.downloadcenter.task.addUris': {
            const uris = body.uris || (body.uri ? [body.uri] : body.urls);
            if (!body.outputDir) return send({ errno: 100010002, result: 'fail', reqid: body.reqid });
            if (!Array.isArray(uris) || uris.length === 0) return send({ errno: 8192, result: 'fail', reqid: body.reqid });
            state.addUrisCalls.push({ uris, outputDir: body.outputDir });
            return send({ result: 'succ', reqid: body.reqid });
          }
          case 'appcgi.downloadcenter.task.query':
            return send({ tasks: state.tasks, result: 'succ', reqid: body.reqid });
          case 'appcgi.downloadcenter.task.pause':
          case 'appcgi.downloadcenter.task.resume':
          case 'appcgi.downloadcenter.task.retry':
          case 'appcgi.downloadcenter.task.delete': {
            const ids = body.taskIds || body.task_ids || body.ids || (body.id ? [body.id] : []);
            if (!Array.isArray(ids) || ids.length === 0) return send({ errno: 100010007, result: 'fail', reqid: body.reqid });
            state.lastAction = { req: body.req, ids };
            return send({ result: 'succ', reqid: body.reqid });
          }
          case 'file.ls': {
            if (body.path === 'vol1/1000/downloads') {
              return send({
                files: [
                  { name: 'movies', dir: 1, uid: 1000 },
                  { name: 'music', dir: 1, uid: 1000 },
                  { name: 'readme.txt', size: 10, uid: 1000 },
                ],
                result: 'succ',
                reqid: body.reqid,
              });
            }
            if (body.path === 'vol1/1000') {
              return send({ files: [{ name: 'downloads', dir: 1, uid: 1000, v: 1 }], result: 'succ', reqid: body.reqid });
            }
            return send({ errno: 4100, result: 'fail', reqid: body.reqid });
          }
          default:
            return send({ errno: 65280, result: 'fail', reqid: body.reqid, msg: `mock: unknown ${body.req}` });
        }
      }

      let message;
      try {
        message = JSON.parse(frame);
      } catch {
        return;
      }

      if (message.req === 'ping') return ws.send(JSON.stringify({ res: 'pong' }));

      if (message.req === 'util.crypto.getRSAPub') {
        return send({ pub: publicKey, si: '72057757246685317', result: 'succ', reqid: message.reqid });
      }

      if (message.req === 'encrypted') {
        try {
          aesKey = privateDecrypt(
            { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
            Buffer.from(message.rsa, 'base64'),
          );
          iv = Buffer.from(message.iv, 'base64');
          const decipher = createDecipheriv('aes-256-cbc', aesKey, iv);
          const plain = Buffer.concat([decipher.update(Buffer.from(message.aes, 'base64')), decipher.final()]);
          const login = JSON.parse(plain.toString('utf8'));

          if (login.user === '2fa') {
            return send({ isBindTwofaSecret: true, isTrustedDevice: false, accessToken: '2fa-token', result: 'succ', reqid: login.reqid });
          }
          if (login.user !== username || login.password !== password) {
            return send({ errno: 131072, result: 'fail', reqid: login.reqid });
          }

          signKey = state.signKey;
          const cipher = createCipheriv('aes-256-cbc', aesKey, iv);
          // fnOS encrypts the raw HMAC key bytes; the client base64-encodes them
          // after decryption and decodes again when signing.
          const secret = Buffer.concat([cipher.update(signKey), cipher.final()]).toString('base64');
          loggedIn = true;
          return send({
            uid: 1000,
            admin: true,
            token: state.token,
            longToken: state.longToken,
            secret,
            backId: '6915b82200000001',
            result: 'succ',
            reqid: login.reqid,
          });
        } catch (error) {
          return send({ errno: 8192, result: 'fail', msg: `mock decrypt failed: ${error.message}` });
        }
      }
    });
  });

  return new Promise((resolve) => {
    httpServer.listen(port, host, () => {
      resolve({
        port: httpServer.address().port,
        state,
        close: () => new Promise((done) => wss.close(() => httpServer.close(done))),
      });
    });
  });
}
