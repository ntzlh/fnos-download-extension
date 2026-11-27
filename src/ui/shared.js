/** Shared helpers for the popup and options pages. */

export function $(selector, root = document) {
  return root.querySelector(selector);
}

export function $all(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Send a message to the service worker and unwrap the response envelope. */
export async function send(type, payload = {}) {
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type, ...payload });
  } catch (error) {
    if (/Receiving end does not exist|message port closed/i.test(String(error && error.message))) {
      throw new Error('后台服务未响应，请重新打开插件或重启浏览器');
    }
    throw error;
  }
  if (!response) throw new Error('后台服务未响应');
  if (!response.ok) {
    const error = new Error((response.error && response.error.message) || '操作失败');
    if (response.error) {
      error.code = response.error.code;
      error.errno = response.error.errno;
    }
    throw error;
  }
  return response.data;
}

/* --------------------------------------------------------------- formatting --- */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function formatBytes(bytes, digits = 1) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return value === 0 ? '0 B' : '—';
  let index = 0;
  let size = value;
  while (size >= 1024 && index < UNITS.length - 1) {
    size /= 1024;
    index += 1;
  }
  const precision = size >= 100 || index === 0 ? 0 : digits;
  return `${size.toFixed(precision)} ${UNITS[index]}`;
}

export function formatSpeed(bytesPerSecond) {
  const value = Number(bytesPerSecond);
  if (!Number.isFinite(value) || value <= 0) return '';
  return `${formatBytes(value)}/s`;
}

export function isSendableUrl(value) {
  if (!value) return false;
  if (/^(magnet|ed2k|thunder):/i.test(value)) return true;
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'ftp:', 'ftps:'].includes(url.protocol);
  } catch {
    return false;
  }
}

export function isRestrictedPage(url) {
  return /^(chrome|edge|about|chrome-extension|moz-extension|brave|vivaldi|opera|file|view-source|devtools):/i.test(
    String(url || ''),
  );
}

/* -------------------------------------------------------------------- toast --- */

let toastTimer = null;

export function toast(message, type = 'info') {
  const node = $('#toast');
  if (!node) {
    // Fallback when the page has no toast container.
    console.log(`[${type}] ${message}`);
    return;
  }
  node.textContent = message;
  node.className = `toast show ${type}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.className = 'toast';
  }, type === 'error' ? 5200 : 2800);
}

/* -------------------------------------------------------------------- icons --- */

const ICON_PATHS = {
  download: '<path d="M12 3v11m0 0 4.2-4.2M12 14l-4.2-4.2M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2" />',
  folder:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />',
  chevron: '<path d="m9 6 6 6-6 6" />',
  chevronDown: '<path d="m6 9 6 6 6-6" />',
  back: '<path d="m15 18-6-6 6-6" />',
  refresh:
    '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />',
  settings: '<path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />',
  pause: '<path d="M9 5v14M15 5v14" />',
  play: '<path d="m8 5 11 7-11 7z" />',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />',
  check: '<path d="m5 13 4 4L19 7" />',
  alert: '<path d="M12 9v4m0 4h.01M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />',
  close: '<path d="m6 6 12 12M18 6 6 18" />',
  nas: '<path d="M4 5h16v5H4zM4 14h16v5H4zM7 7.5h.01M7 16.5h.01" />',
  external: '<path d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />',
  key: '<path d="M14 7a4 4 0 1 1-3.2 6.4L9 15.2V18H6v3H3v-3.8l5.6-5.6A4 4 0 0 1 14 7Z" />',
};

export function icon(name, size = 16, className = '') {
  const span = document.createElement('span');
  span.className = `icon ${className}`.trim();
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
  return span;
}

export function setBusy(button, busy) {
  if (!button) return;
  button.disabled = !!busy;
  button.classList.toggle('busy', !!busy);
}
