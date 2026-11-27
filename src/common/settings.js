/**
 * Settings + credential storage.
 *
 * - Non-secret settings live in chrome.storage.local.
 * - The fnOS token/secret are stored in chrome.storage.local so an expired
 *   WebSocket session can be restored without the password.
 * - The password is only kept when the user opts in ("记住密码"); otherwise it
 *   lives in chrome.storage.session (memory, cleared when the browser closes).
 */

export const SETTINGS_KEY = 'settings';
export const AUTH_KEY = 'auth';
export const PASSWORD_KEY = 'password';

export const DEFAULT_SETTINGS = {
  host: '',
  port: 5666,
  scheme: 'http',
  username: '',
  saveDir: '',
  rememberPassword: true,
  notify: true,
  addContextMenu: true,
  deviceId: '',
};

export function normalizeEndpoint(rawHost, port, scheme) {
  let host = String(rawHost || '').trim();
  let protocol = scheme === 'https' ? 'https' : 'http';
  let portNumber = Number(port) || (protocol === 'https' ? 5667 : 5666);

  if (!host) return { host: '', port: portNumber, scheme: protocol };

  if (/^https?:\/\//i.test(host)) {
    try {
      const url = new URL(host);
      protocol = url.protocol === 'https:' ? 'https' : 'http';
      portNumber = url.port ? Number(url.port) : protocol === 'https' ? 5667 : 5666;
      host = url.hostname;
    } catch {
      host = host.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    }
  } else if (host.includes('/')) {
    host = host.split('/')[0];
  }

  // Allow "192.168.1.4:5666" in the host field.
  const match = host.match(/^\[([^\]]+)\](?::(\d+))?$/) || host.match(/^([^:]+)(?::(\d+))?$/);
  if (match) {
    host = match[1];
    if (match[2]) portNumber = Number(match[2]);
  }

  return { host, port: portNumber, scheme: protocol };
}

export function isValidSettings(settings) {
  return !!(
    settings &&
    settings.host &&
    Number.isInteger(Number(settings.port)) &&
    Number(settings.port) > 0 &&
    Number(settings.port) < 65536 &&
    settings.username
  );
}

export function buildWsUrl(settings) {
  const scheme = settings.scheme === 'https' ? 'wss' : 'ws';
  const host = settings.host.includes(':') ? `[${settings.host}]` : settings.host;
  return `${scheme}://${host}:${settings.port}/websocket?type=main`;
}

export function buildBaseUrl(settings) {
  const scheme = settings.scheme === 'https' ? 'https' : 'http';
  const host = settings.host.includes(':') ? `[${settings.host}]` : settings.host;
  return `${scheme}://${host}:${settings.port}`;
}

export async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const merged = { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
  // Never keep the password inside the settings object (older builds did).
  if (Object.prototype.hasOwnProperty.call(merged, 'password')) {
    delete merged.password;
    await chrome.storage.local.set({ [SETTINGS_KEY]: merged });
  }
  return merged;
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getAuth() {
  const local = await chrome.storage.local.get(AUTH_KEY);
  if (local[AUTH_KEY]) return local[AUTH_KEY];
  const session = await chrome.storage.session.get(AUTH_KEY);
  return session[AUTH_KEY] || null;
}

/**
 * Store the fnOS session token/secret. When the user does not want the
 * credentials remembered, the token lives in session storage instead, so it is
 * gone after the browser restarts.
 */
export async function saveAuth(auth, { persistent = true } = {}) {
  if (!auth) return clearAuth();
  const target = persistent ? chrome.storage.local : chrome.storage.session;
  const other = persistent ? chrome.storage.session : chrome.storage.local;
  await target.set({ [AUTH_KEY]: auth });
  await other.remove(AUTH_KEY);
}

export async function clearAuth() {
  await chrome.storage.local.remove(AUTH_KEY);
  await chrome.storage.session.remove(AUTH_KEY);
}

export async function hasPassword() {
  const local = await chrome.storage.local.get(PASSWORD_KEY);
  if (local[PASSWORD_KEY]) return true;
  const session = await chrome.storage.session.get(PASSWORD_KEY);
  return !!session[PASSWORD_KEY];
}

export async function setPassword(password, remember) {
  if (!password) return clearPassword();
  if (remember) {
    await chrome.storage.local.set({ [PASSWORD_KEY]: password });
    await chrome.storage.session.remove(PASSWORD_KEY);
  } else {
    await chrome.storage.session.set({ [PASSWORD_KEY]: password });
    await chrome.storage.local.remove(PASSWORD_KEY);
  }
  return undefined;
}

export async function getPassword(settings) {
  const local = await chrome.storage.local.get(PASSWORD_KEY);
  if (local[PASSWORD_KEY]) return local[PASSWORD_KEY];
  const session = await chrome.storage.session.get(PASSWORD_KEY);
  if (session[PASSWORD_KEY]) return session[PASSWORD_KEY];
  return '';
}

export async function clearPassword() {
  await chrome.storage.local.remove(PASSWORD_KEY);
  await chrome.storage.session.remove(PASSWORD_KEY);
}

export async function ensureDeviceId() {
  const settings = await getSettings();
  if (settings.deviceId) return settings.deviceId;
  const deviceId = `ext-${crypto.randomUUID()}`;
  await saveSettings({ deviceId });
  return deviceId;
}
