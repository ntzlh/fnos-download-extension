/**
 * Minimal fnOS WebSocket client.
 *
 * Protocol summary (reverse engineered by the community, see
 * https://fnosp.github.io/fnnas-api/):
 *   - endpoint: ws(s)://host:port/websocket?type=main
 *   - every request is a JSON object with `req`, `reqid` and request fields;
 *   - after login, each frame is prefixed with base64(HMAC-SHA256(json));
 *   - login itself is an AES+RSA encrypted `user.login` request;
 *   - `{"req":"ping"}` keeps the socket alive.
 */

import {
  buildLoginFrame,
  decryptLoginSecret,
  generateDeviceId,
  generateReqid,
  signPayload,
} from './crypto.js';
import { AuthRequiredError, FnosApiError, TwoFactorRequiredError, errnoMessage } from './errors.js';

const DEFAULT_TIMEOUT = 15000;
const HEARTBEAT_MS = 30000;

export class FnosClient {
  #ws = null;
  #openPromise = null;
  #pending = new Map();
  #publicKey = null;
  #sessionId = null;
  #secret = null;
  #closed = false;
  #heartbeat = null;
  #loginWaiter = null;

  constructor({ url, deviceId, logger, onLog } = {}) {
    this.url = url;
    this.deviceId = deviceId || generateDeviceId();
    this.logger = logger || (() => {});
    this.onLog = onLog || (() => {});
    this.logs = [];
  }

  get isOpen() {
    return !!this.#ws && this.#ws.readyState === WebSocket.OPEN;
  }

  get isLoggedIn() {
    return !!this.#secret;
  }

  get sessionId() {
    return this.#sessionId;
  }

  /* ------------------------------------------------------------- logging --- */

  #log(direction, text) {
    const entry = {
      time: new Date().toISOString(),
      direction,
      text: typeof text === 'string' ? text : JSON.stringify(text),
    };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    this.onLog(entry);
    this.logger(`[fnOS ${direction}] ${entry.text}`);
  }

  /* ------------------------------------------------------------ lifecycle --- */

  async open(timeout = 8000) {
    if (this.isOpen && this.#publicKey) return;
    if (this.#openPromise) return this.#openPromise;
    this.#closed = false;

    this.#openPromise = (async () => {
      const ws = new WebSocket(this.url);
      this.#ws = ws;
      ws.addEventListener('message', (event) => this.#handleMessage(event.data));
      ws.addEventListener('close', () => this.#handleClose());
      ws.addEventListener('error', () => {
        // The close handler rejects pending requests; nothing else to do.
      });

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('连接超时')), timeout);
        const cleanup = () => {
          clearTimeout(timer);
          ws.removeEventListener('open', onOpen);
          ws.removeEventListener('error', onError);
        };
        const onOpen = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error('无法建立 WebSocket 连接'));
        };
        ws.addEventListener('open', onOpen, { once: true });
        ws.addEventListener('error', onError, { once: true });
      });

      const response = await this.#requestRaw('util.crypto.getRSAPub', {}, { sign: false, timeout });
      if (!response || !response.pub || !response.si) {
        throw new Error('飞牛未返回登录公钥，请确认地址端口是否正确');
      }
      this.#publicKey = response.pub;
      this.#sessionId = response.si;
      this.#startHeartbeat();
    })();

    try {
      await this.#openPromise;
    } finally {
      this.#openPromise = null;
    }
  }

  close() {
    this.#closed = true;
    this.#secret = null;
    this.#publicKey = null;
    if (this.#heartbeat) {
      clearInterval(this.#heartbeat);
      this.#heartbeat = null;
    }
    if (this.#ws) {
      try {
        this.#ws.close();
      } catch {
        /* ignore */
      }
      this.#ws = null;
    }
    this.#rejectPending(new Error('连接已关闭'));
  }

  #handleClose() {
    this.#secret = null;
    this.#publicKey = null;
    if (this.#heartbeat) {
      clearInterval(this.#heartbeat);
      this.#heartbeat = null;
    }
    this.#rejectPending(new Error('与飞牛的连接已断开'));
  }

  #startHeartbeat() {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = setInterval(() => {
      if (this.isOpen) this.#ws.send(JSON.stringify({ req: 'ping' }));
    }, HEARTBEAT_MS);
  }

  #rejectPending(error) {
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.#pending.clear();
    if (this.#loginWaiter) {
      this.#loginWaiter.reject(error);
      this.#loginWaiter = null;
    }
  }

  /* -------------------------------------------------------------- messaging --- */

  #handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      this.#log('←', String(raw));
      return;
    }
    this.#log('←', message);

    if (message && message.res === 'pong') return;

    const reqid = message && typeof message.reqid === 'string' ? message.reqid : null;
    if (reqid && this.#pending.has(reqid)) {
      const entry = this.#pending.get(reqid);
      this.#pending.delete(reqid);
      clearTimeout(entry.timer);
      entry.resolve(message);
      return;
    }

    if (this.#loginWaiter && (message.errno != null || message.result || message.isBindTwofaSecret)) {
      const waiter = this.#loginWaiter;
      this.#loginWaiter = null;
      waiter.resolve(message);
    }
  }

  #awaitResponse(reqid, timeout) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(reqid);
        reject(new Error('等待飞牛响应超时'));
      }, timeout);
      this.#pending.set(reqid, { resolve, reject, timer });
    });
  }

  #send(frame) {
    if (!this.isOpen) throw new Error('WebSocket 尚未连接');
    this.#log('→', frame);
    this.#ws.send(frame);
  }

  async #requestRaw(req, payload = {}, { sign = true, timeout = DEFAULT_TIMEOUT } = {}) {
    if (sign && !this.#secret) throw new AuthRequiredError();
    const reqid = generateReqid();
    const body = { ...payload, req, reqid };
    const json = JSON.stringify(body);
    const frame = sign ? `${await signPayload(this.#secret, json)}${json}` : json;
    const wait = this.#awaitResponse(reqid, timeout);
    this.#send(frame);
    return wait;
  }

  /**
   * Send a signed request. Throws FnosApiError when the server returns errno.
   */
  async request(req, payload = {}, options = {}) {
    const response = await this.#requestRaw(req, payload, options);
    if (response && response.errno != null)
      throw new FnosApiError(errnoMessage(response.errno, response.msg), {
        errno: response.errno,
        req,
        raw: response,
      });
    return response;
  }

  /* ------------------------------------------------------------------ auth --- */

  async loginWithPassword({ username, password, deviceName = 'Chrome Extension' }) {
    await this.open();
    if (!this.#publicKey || !this.#sessionId) throw new Error('缺少登录公钥');

    const reqid = generateReqid();
    const { frame, aesKey, iv } = await buildLoginFrame({
      publicKeyPem: this.#publicKey,
      sessionId: this.#sessionId,
      reqid,
      user: username,
      password,
      deviceId: this.deviceId,
      deviceName,
    });

    const responsePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#loginWaiter = null;
        reject(new Error('登录超时'));
      }, DEFAULT_TIMEOUT);
      this.#loginWaiter = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });

    this.#pending.set(reqid, {
      resolve: (value) => {
        if (this.#loginWaiter) {
          const waiter = this.#loginWaiter;
          this.#loginWaiter = null;
          waiter.resolve(value);
        }
      },
      reject: (error) => {
        if (this.#loginWaiter) {
          const waiter = this.#loginWaiter;
          this.#loginWaiter = null;
          waiter.reject(error);
        }
      },
      timer: null,
    });

    this.#send(JSON.stringify(frame));
    const response = await responsePromise;
    this.#pending.delete(reqid);

    if (!response) throw new Error('登录失败：无响应');
    if (response.isBindTwofaSecret || response.isTwofaEnforced) throw new TwoFactorRequiredError();
    if (response.errno != null)
      throw new FnosApiError(errnoMessage(response.errno, response.msg), {
        errno: response.errno,
        req: 'user.login',
        raw: response,
      });
    if (response.result !== 'succ' || !response.secret)
      throw new FnosApiError(response.msg || '登录失败', { req: 'user.login', raw: response });

    const secret = await decryptLoginSecret(response.secret, aesKey, iv);
    this.#secret = secret;

    return {
      uid: response.uid,
      admin: response.admin,
      token: response.token || null,
      longToken: response.longToken || null,
      secret,
      backId: response.backId || null,
    };
  }

  /**
   * Restore a session from a previously stored secret/token.
   * Returns true on success.
   */
  async loginWithToken({ token, longToken, secret }) {
    await this.open();
    if (!secret) throw new AuthRequiredError();
    this.#secret = secret;

    const auth = await this.#requestRaw(
      'user.authToken',
      { main: true, token, si: this.#sessionId },
      { timeout: 8000 },
    );

    if (auth && auth.errno == null && auth.result !== 'fail') return true;

    if (auth && auth.errno === 135168 && longToken) {
      const fallback = await this.#requestRaw(
        'user.tokenLogin',
        {
          deviceType: 'Browser',
          deviceName: 'Chrome Extension',
          did: this.deviceId,
          si: this.#sessionId,
          token: longToken,
        },
        { timeout: 8000 },
      );
      if (fallback && fallback.errno == null && fallback.result !== 'fail') return true;
    }

    this.#secret = null;
    return false;
  }

  async logout() {
    try {
      await this.request('user.logout', {}, { timeout: 4000 });
    } catch {
      /* best effort */
    } finally {
      this.close();
    }
  }
}
