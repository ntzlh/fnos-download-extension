/**
 * Service worker: owns the fnOS connection, context menus and messaging.
 */

import {
  buildBaseUrl,
  buildWsUrl,
  clearAuth,
  clearPassword,
  ensureDeviceId,
  getAuth,
  getPassword,
  getSettings,
  hasPassword,
  isValidSettings,
  normalizeEndpoint,
  saveAuth,
  saveSettings,
  setPassword,
} from './common/settings.js';
import { FnosClient } from './fnos/client.js';
import {
  addUri,
  getDefaultSaveDir,
  getUserStorage,
  getHostInfo,
  listDirectory,
  normalizeDir,
  queryTasks,
  taskAction,
} from './fnos/api.js';
import {
  AuthRequiredError,
  NotConfiguredError,
  TwoFactorRequiredError,
  describeNetworkError,
  isAuthErrno,
} from './fnos/errors.js';

const IDLE_CLOSE_MS = 60_000;
const LOG_LIMIT = 250;
const URL_PATTERN = /(magnet:\?[^\s"'<>]+|(?:https?|ftps?|ed2k|thunder):\/\/[^\s"'<>]+)/gi;

let client = null;
let clientKey = '';
let connecting = null;
let idleTimer = null;
let logs = [];

/* ------------------------------------------------------------------ logging --- */

function sanitize(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(sanitize);
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (/^(secret|password|token|longToken|accessToken)$/i.test(key) && typeof child === 'string') {
      out[key] = '***';
    } else if (typeof child === 'object') {
      out[key] = sanitize(child);
    } else {
      out[key] = child;
    }
  }
  return out;
}

function log(entry) {
  const text = entry.text.length > 2000 ? `${entry.text.slice(0, 2000)}…` : entry.text;
  logs.push({ ...entry, text });
  if (logs.length > LOG_LIMIT) logs = logs.slice(-LOG_LIMIT);
  chrome.storage.session.set({ fnosLogs: logs }).catch(() => {});
}

async function loadLogs() {
  if (logs.length) return logs;
  const stored = await chrome.storage.session.get('fnosLogs');
  logs = Array.isArray(stored.fnosLogs) ? stored.fnosLogs : [];
  return logs;
}

/* --------------------------------------------------------------- connection --- */

function touch() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    // Only drop the socket when no UI is likely to be watching.
    disconnect();
  }, IDLE_CLOSE_MS);
}

function disconnect() {
  if (client) {
    client.close();
    client = null;
  }
  clientKey = '';
  connecting = null;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

async function getClient({ force = false } = {}) {
  const settings = await getSettings();
  if (!isValidSettings(settings)) throw new NotConfiguredError();
  const key = `${buildWsUrl(settings)}|${settings.username}`;

  if (!force && client && client.isLoggedIn && clientKey === key) {
    touch();
    return client;
  }
  if (connecting && !force) return connecting;
  log({ time: new Date().toISOString(), direction: '·', text: `建立连接（force=${!!force}）` });

  disconnect();
  const deviceId = await ensureDeviceId();
  const instance = new FnosClient({
    url: buildWsUrl(settings),
    deviceId,
    onLog: (entry) => {
      let text = entry.text;
      try {
        text = JSON.stringify(sanitize(JSON.parse(entry.text)));
      } catch {
        /* keep raw text */
      }
      log({ ...entry, text });
    },
  });

  connecting = (async () => {
    try {
      await instance.open();
      log({ time: new Date().toISOString(), direction: '·', text: 'WebSocket 已连接' });

      const auth = await getAuth();
      if (auth && auth.secret && (auth.token || auth.longToken)) {
        const restored = await instance.loginWithToken(auth).catch(() => false);
        if (restored) {
          log({ time: new Date().toISOString(), direction: '·', text: '已使用保存的登录状态恢复会话' });
          client = instance;
          clientKey = key;
          touch();
          return instance;
        }
        log({ time: new Date().toISOString(), direction: '·', text: '保存的登录状态已失效，改用密码登录' });
      }

      const password = await getPassword(settings);
      if (!password) {
        log({ time: new Date().toISOString(), direction: '·', text: '没有可用的密码，等待用户输入' });
        throw new AuthRequiredError('需要登录飞牛，请在设置中填写密码');
      }
      log({ time: new Date().toISOString(), direction: '·', text: `正在使用账号 ${settings.username} 登录` });
      if (!settings.username) throw new NotConfiguredError();

      let session;
      try {
        session = await instance.loginWithPassword({
          username: settings.username,
          password,
          deviceName: 'Chrome Extension',
        });
      } catch (error) {
        if (error instanceof TwoFactorRequiredError) {
          throw new TwoFactorRequiredError(
            '该飞牛账号开启了两步验证，插件暂不支持。建议新建一个普通账号专供下载使用。',
          );
        }
        throw error;
      }

      log({ time: new Date().toISOString(), direction: '·', text: '密码登录成功' });
      await saveAuth(
        {
          username: settings.username,
          uid: session.uid,
          token: session.token,
          longToken: session.longToken,
          secret: session.secret,
          updatedAt: Date.now(),
        },
        { persistent: settings.rememberPassword !== false },
      );

      client = instance;
      clientKey = key;
      touch();
      return client;
    } catch (error) {
      instance.close();
      if (/无法建立 WebSocket|连接超时/.test(String(error && error.message))) {
        throw new Error(describeNetworkError(error, buildBaseUrl(settings)));
      }
      throw error;
    } finally {
      connecting = null;
    }
  })();

  return connecting;
}

function invalidateClient() {
  disconnect();
}

async function withClient(fn, { retry = true } = {}) {
  let instance = await getClient();
  try {
    return await fn(instance);
  } catch (error) {
    const authIssue = error instanceof AuthRequiredError || (error && isAuthErrno(error.errno));
    const disconnected = /连接已断开|连接已关闭|未连接|WebSocket 尚未连接/.test(String(error && error.message));
    if (retry && (authIssue || disconnected)) {
      invalidateClient();
      instance = await getClient({ force: true });
      return fn(instance);
    }
    throw error;
  }
}

/* ------------------------------------------------------------------- helpers --- */

async function resolveSaveDir(settings, instance) {
  if (settings.saveDir) return normalizeDir(settings.saveDir);
  const fromServer = await getDefaultSaveDir(instance).catch(() => null);
  if (fromServer) {
    await saveSettings({ saveDir: fromServer });
    return fromServer;
  }
  const auth = await getAuth();
  if (auth && auth.uid) {
    const storage = await getUserStorage(instance).catch(() => []);
    const volume = storage[0] ? storage[0].id : 1;
    return `/vol${volume}/${auth.uid}`;
  }
  return '';
}

function extractUrl(text) {
  if (!text) return '';
  const matches = String(text).match(URL_PATTERN);
  if (!matches || !matches.length) return '';
  return matches[0].replace(/[.,;)\]}'"]+$/g, '');
}

function isSupportedUrl(value) {
  if (!value) return false;
  if (/^(magnet|ed2k|thunder):/i.test(value)) return true;
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'ftp:', 'ftps:'].includes(url.protocol);
  } catch {
    return false;
  }
}

function friendlyError(error) {
  if (!error) return '未知错误';
  if (error instanceof NotConfiguredError) return '请先在设置中配置飞牛 NAS 地址和账号';
  if (error instanceof AuthRequiredError) return '登录已过期，请打开插件重新输入密码';
  if (error instanceof TwoFactorRequiredError) return error.message;
  if (error.name === 'FnosApiError') return error.message;
  if (/超时|timeout/i.test(error.message)) return '连接飞牛超时，请确认 NAS 在线且地址端口正确';
  if (/无法建立 WebSocket|连接被拒绝|ENOTFOUND/i.test(error.message)) return error.message;
  return error.message || String(error);
}

function serializeError(error) {
  return {
    message: friendlyError(error),
    code: error && error.code ? error.code : undefined,
    errno: error && error.errno != null ? error.errno : undefined,
    name: error && error.name,
  };
}

async function notify(title, message, level = 'basic') {
  const settings = await getSettings();
  if (!settings.notify && level !== 'error') return;
  try {
    await chrome.notifications.create(`fnos-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message,
      priority: level === 'error' ? 2 : 0,
    });
  } catch {
    /* notifications can be disabled by the OS */
  }
}

async function badge(text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
    if (text) setTimeout(() => chrome.action.setBadgeText({ text: '' }).catch(() => {}), 3000);
  } catch {
    /* ignore */
  }
}

async function sendUrlToNas(url, overrideDir) {
  await chrome.action.setBadgeText({ text: '' }).catch(() => {});
  const settings = await getSettings();
  if (!isValidSettings(settings)) throw new NotConfiguredError();
  if (!isSupportedUrl(url)) throw new Error('不支持的链接类型');

  const result = await withClient(async (instance) => {
    const dir = overrideDir ? normalizeDir(overrideDir) : await resolveSaveDir(settings, instance);
    if (!dir) throw new Error('还没有设置保存目录，请在插件中选择一个目录');
    const response = await addUri(instance, url, dir);
    return { dir, response };
  }, { retry: false });

  await badge('✓', '#16a34a');
  await notify('已发送到飞牛下载', `${url.slice(0, 120)}\n保存到 ${result.dir}`);
  return { dir: result.dir, duplicate: !!result.response.duplicate };
}

/* ------------------------------------------------------------- context menus --- */

async function rebuildMenus() {
  const settings = await getSettings();
  await chrome.contextMenus.removeAll();
  if (!settings.addContextMenu) return;
  chrome.contextMenus.create({
    id: 'fnos-send-link',
    title: '发送链接到飞牛下载',
    contexts: ['link'],
  });
  chrome.contextMenus.create({
    id: 'fnos-send-page',
    title: '发送本页到飞牛下载',
    contexts: ['page'],
  });
  chrome.contextMenus.create({
    id: 'fnos-send-selection',
    title: '发送选中的链接到飞牛下载',
    contexts: ['selection'],
  });
}

chrome.runtime.onInstalled.addListener(() => {
  rebuildMenus().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  rebuildMenus().catch(() => {});
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  let url = '';
  if (info.menuItemId === 'fnos-send-link') url = info.linkUrl || '';
  else if (info.menuItemId === 'fnos-send-page') url = info.pageUrl || '';
  else if (info.menuItemId === 'fnos-send-selection') url = extractUrl(info.selectionText);

  if (!url) {
    await notify('没有找到链接', '请选中一段包含链接或磁力链接的文字后重试', 'error');
    return;
  }
  try {
    await sendUrlToNas(url);
  } catch (error) {
    await badge('!', '#dc2626');
    await notify('发送失败', friendlyError(error), 'error');
    if (error instanceof NotConfiguredError) chrome.runtime.openOptionsPage();
  }
});

/* ------------------------------------------------------------------ messaging --- */

async function handleMessage(message) {
  const type = message && message.type;
  switch (type) {
    case 'health':
      return { ok: true, connected: !!(client && client.isLoggedIn) };

    case 'settings:get': {
      const settings = await getSettings();
      const auth = await getAuth();
      return {
        settings,
        hasPassword: await hasPassword(),
        hasAuth: !!(auth && auth.secret && (auth.token || auth.longToken)),
        uid: auth ? auth.uid : null,
      };
    }

    case 'settings:save': {
      const patch = { ...(message.patch || {}) };
      const newPassword = typeof patch.password === 'string' ? patch.password : '';
      const passwordProvided = Object.prototype.hasOwnProperty.call(patch, 'password');
      delete patch.password;
      const before = await getSettings();
      if (patch.host != null || patch.port != null || patch.scheme != null) {
        const endpoint = normalizeEndpoint(
          patch.host != null ? patch.host : before.host,
          patch.port != null ? patch.port : before.port,
          patch.scheme != null ? patch.scheme : before.scheme,
        );
        patch.host = endpoint.host;
        patch.port = endpoint.port;
        patch.scheme = endpoint.scheme;
      }
      if (patch.saveDir != null) patch.saveDir = normalizeDir(patch.saveDir);
      if (patch.username != null) patch.username = String(patch.username).trim();

      const endpointChanged =
        (patch.host != null && patch.host !== before.host) ||
        (patch.port != null && Number(patch.port) !== Number(before.port)) ||
        (patch.scheme != null && patch.scheme !== before.scheme);
      const userChanged = patch.username != null && patch.username !== before.username;

      await saveSettings(patch);
      if (endpointChanged || userChanged) {
        await clearAuth();
        invalidateClient();
      }

      if (passwordProvided && newPassword) {
        const remember = patch.rememberPassword != null ? !!patch.rememberPassword : before.rememberPassword;
        await setPassword(newPassword, remember);
        await clearAuth();
        invalidateClient();
      } else if (patch.rememberPassword != null && patch.rememberPassword !== before.rememberPassword) {
        const password = await getPassword(before);
        if (password) await setPassword(password, patch.rememberPassword);
        const sessionAuth = await getAuth();
        if (sessionAuth) await saveAuth(sessionAuth, { persistent: patch.rememberPassword });
      }

      if (patch.addContextMenu != null && patch.addContextMenu !== before.addContextMenu) {
        await rebuildMenus();
      }

      const settings = await getSettings();
      return {
        settings,
        hasPassword: await hasPassword(),
        hasAuth: !!(await getAuth()),
      };
    }

    case 'settings:test': {
      invalidateClient();
      const instance = await getClient({ force: true });
      const [host, storage] = await Promise.all([
        getHostInfo(instance).catch(() => ({ hostName: '', trimVersion: '' })),
        getUserStorage(instance).catch(() => []),
      ]);
      const defaultDir = await getDefaultSaveDir(instance).catch(() => null);
      return {
        hostName: host.hostName,
        version: host.trimVersion,
        storage,
        defaultDir,
      };
    }

    case 'settings:clear-auth':
      await clearAuth();
      await clearPassword();
      invalidateClient();
      return { cleared: true };

    case 'download:add': {
      const url = message.url;
      const dir = message.dir ? normalizeDir(message.dir) : '';
      return sendUrlToNas(url, dir);
    }

    case 'download:tasks':
      return withClient((instance) => queryTasks(instance));

    case 'download:action':
      return withClient((instance) => taskAction(instance, message.action, message.id));

    case 'download:default-dir': {
      const settings = await getSettings();
      return withClient(async (instance) => {
        const dir = await resolveSaveDir(settings, instance);
        return { dir };
      });
    }

    case 'fs:list':
      return withClient((instance) => listDirectory(instance, message.path));

    case 'fs:roots': {
      const auth = await getAuth();
      const storage = await withClient((instance) => getUserStorage(instance));
      const uid = auth && auth.uid ? auth.uid : 1000;
      return {
        uid,
        roots: storage.map((volume) => `/vol${volume.id}/${uid}`),
      };
    }

    case 'logs:get':
      return { logs: await loadLogs() };

    case 'logs:clear':
      logs = [];
      await chrome.storage.session.remove('fnosLogs');
      return { cleared: true };

    case 'ui:open-options':
      await chrome.runtime.openOptionsPage();
      return { opened: true };

    case 'ui:open-nas': {
      const settings = await getSettings();
      if (!isValidSettings(settings)) throw new NotConfiguredError();
      const url = `${buildBaseUrl(settings)}/`;
      await chrome.tabs.create({ url });
      return { opened: true };
    }

    default:
      throw new Error(`Unknown message: ${type}`);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({ ok: false, error: serializeError(error) }));
  return true;
});

chrome.runtime.onSuspend.addListener(() => {
  disconnect();
});

export { handleMessage, sendUrlToNas, friendlyError, extractUrl, isSupportedUrl };
