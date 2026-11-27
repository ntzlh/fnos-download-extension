/**
 * fnOS Download Center + file browser helpers.
 *
 * Request names come from the fnOS web bundle / trim-cli and the public API
 * documentation; response shapes differ slightly between fnOS versions, so the
 * parsers below are deliberately tolerant.
 */

import { FnosApiError } from './errors.js';

export const RETRYABLE_ERRNOS = new Set([8192, 100000002]);

export function normalizeDir(dir) {
  let value = String(dir || '').trim();
  if (!value) return '';
  if (!value.startsWith('/')) value = `/${value}`;
  value = value.replace(/\/+/g, '/');
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

/** file.ls wants paths like "vol1/1000/downloads" (no leading slash). */
export function toFileApiPath(dir) {
  const norm = normalizeDir(dir);
  return norm ? norm.replace(/^\//, '') : null;
}

/** Extract the first string that looks like an absolute fnOS storage path. */
function findStoragePath(value, depth = 0) {
  if (value == null || depth > 4) return null;
  if (typeof value === 'string') {
    return /^\/vol\d+\/[^/]/.test(value) ? value : null;
  }
  if (typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'string' && /^(dir|path|saveDir|save_dir|outputDir|downloadDir|defaultDir)$/i.test(key)) {
      const normalized = normalizeDir(child);
      if (normalized.startsWith('/vol')) return normalized;
    }
  }
  for (const child of Object.values(value)) {
    const found = findStoragePath(child, depth + 1);
    if (found) return found;
  }
  return null;
}

export async function getDefaultSaveDir(client) {
  const response = await client.request('appcgi.downloadcenter.config.getDefaultSaveDir', {}, { timeout: 8000 });
  return findStoragePath(response);
}

export async function getHostInfo(client) {
  const response = await client.request('appcgi.sysinfo.getHostName', {}, { timeout: 8000 });
  const data = response.data || response;
  return {
    hostName: data.hostName || data.hostname || '',
    trimVersion: data.trimVersion || data.version || '',
  };
}

export async function getUserStorage(client) {
  const response = await client.request(
    'stor.getUserStorage',
    { spaceInfo: true, storInfo: true, quotaInfo: true },
    { timeout: 8000 },
  );
  const stor = Array.isArray(response.stor) ? response.stor : [];
  return stor.map((item) => ({ id: item.id, fstype: item.fstype, level: item.level }));
}

/**
 * Add a download task from a URI (http/https/ftp/magnet/ed2k/thunder/...).
 *
 * The documented parameter is `outputDir`; `uris` is the plural form used by
 * fnOS' own download app. A couple of alternate shapes are retried for older
 * builds that only accept a single `uri`.
 */
export async function addUri(client, uri, outputDir) {
  const dir = normalizeDir(outputDir);
  const candidates = [
    { name: 'uris', payload: { uris: [uri], outputDir: dir } },
    { name: 'uri', payload: { uri, outputDir: dir } },
    { name: 'urls', payload: { urls: [uri], outputDir: dir } },
  ];

  let lastError = null;
  for (const candidate of candidates) {
    try {
      const response = await client.request('appcgi.downloadcenter.task.addUris', candidate.payload, {
        timeout: 20000,
      });
      return { ...response, _shape: candidate.name };
    } catch (error) {
      lastError = error;
      const retryable = error instanceof FnosApiError && RETRYABLE_ERRNOS.has(error.errno);
      const duplicate = error instanceof FnosApiError && error.errno === 100010008;
      if (duplicate) return { result: 'succ', duplicate: true };
      if (!retryable) throw error;
    }
  }
  throw lastError;
}

const TASK_LIST_KEYS = ['tasks', 'list', 'items', 'taskList', 'rows'];
const TASK_WRAPPER_KEYS = ['data', 'result', 'payload'];

function asArray(value, depth = 0) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object' || depth > 3) return null;
  for (const key of TASK_LIST_KEYS) {
    if (Array.isArray(value[key])) return value[key];
  }
  for (const key of TASK_WRAPPER_KEYS) {
    if (value[key] && typeof value[key] === 'object') {
      const nested = asArray(value[key], depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function pick(source, keys) {
  for (const key of keys) {
    if (source[key] != null && source[key] !== '') return source[key];
  }
  return undefined;
}

function toNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

const STATE_TEXT = {
  0: '等待中',
  1: '下载中',
  2: '已暂停',
  3: '已完成',
  4: '错误',
  5: '已暂停',
  6: '校验中',
};

function normalizeTask(raw, index) {
  const id = pick(raw, ['id', 'taskId', 'task_id', 'gid', 'tid', 'hash']);
  const name = pick(raw, ['name', 'title', 'fileName', 'file_name', 'displayName', 'taskName']);
  const stateRaw = pick(raw, ['state', 'status', 'taskState', 'task_state', 'stat']);
  const stateText = pick(raw, ['stateText', 'state_text', 'statusText', 'status_text', 'stateName', 'msg']);

  let progress = toNumber(pick(raw, ['progress', 'percent', 'percentage', 'ratio', 'progressPercent']));
  if (progress != null && progress <= 1) progress *= 100;
  if (progress != null) progress = Math.max(0, Math.min(100, progress));

  const size = toNumber(pick(raw, ['size', 'totalSize', 'total_size', 'fileSize', 'total']));
  const downloaded = toNumber(pick(raw, ['downloaded', 'downloadSize', 'download_size', 'completedSize', 'done']));
  const speed = toNumber(pick(raw, ['speed', 'downloadSpeed', 'download_speed', 'dlspeed', 'rate']));
  const eta = toNumber(pick(raw, ['eta', 'remaining', 'leftTime', 'left_time']));
  const error = pick(raw, ['error', 'errorMsg', 'error_msg', 'errmsg']);

  let stateKey = 'unknown';
  if (typeof stateRaw === 'string' && /[a-z]/i.test(stateRaw)) {
    const lower = stateRaw.toLowerCase();
    if (/pause/.test(lower)) stateKey = 'paused';
    else if (/error|fail/.test(lower)) stateKey = 'error';
    else if (/done|complete|finish|success/.test(lower)) stateKey = 'done';
    else if (/wait|queue|pending/.test(lower)) stateKey = 'waiting';
    else if (/download|running|active/.test(lower)) stateKey = 'downloading';
  } else if (typeof stateRaw === 'number') {
    const map = { 0: 'waiting', 1: 'downloading', 2: 'paused', 3: 'done', 4: 'error', 5: 'paused', 6: 'checking' };
    stateKey = map[stateRaw] || 'unknown';
  } else if (progress != null && progress >= 100) {
    stateKey = 'done';
  }

  return {
    id: id != null ? String(id) : `task-${index}`,
    rawId: id,
    name: name != null ? String(name) : `任务 ${index + 1}`,
    stateKey,
    stateText:
      stateText || (typeof stateRaw === 'number' ? STATE_TEXT[stateRaw] : undefined) || STATE_TEXT[stateRaw] || '',
    progress: progress ?? null,
    size: size ?? null,
    downloaded: downloaded ?? null,
    speed: speed ?? null,
    eta: eta ?? null,
    error: error ? String(error) : '',
    raw,
  };
}

export async function queryTasks(client) {
  const response = await client.request(
    'appcgi.downloadcenter.task.query',
    { init_flag: true, state_filter: 65535 },
    { timeout: 12000 },
  );
  const list = asArray(response);
  if (!list) return { tasks: [], unrecognized: true, raw: response };
  return { tasks: list.map(normalizeTask), unrecognized: false, raw: response };
}

/** Pause / resume / retry / delete one task; parameter names vary by version. */
export async function taskAction(client, action, taskId) {
  const reqMap = {
    pause: 'appcgi.downloadcenter.task.pause',
    resume: 'appcgi.downloadcenter.task.resume',
    retry: 'appcgi.downloadcenter.task.retry',
    delete: 'appcgi.downloadcenter.task.delete',
  };
  const req = reqMap[action];
  if (!req) throw new Error(`Unknown task action: ${action}`);

  const id = typeof taskId === 'number' ? taskId : /^\d+$/.test(String(taskId)) ? Number(taskId) : taskId;
  const candidates = [
    { taskIds: [id] },
    { task_ids: [id] },
    { ids: [id] },
    { id },
  ];
  if (action === 'delete') for (const payload of candidates) payload.deleteFiles = false;

  let lastError = null;
  for (const payload of candidates) {
    try {
      return await client.request(req, payload, { timeout: 10000 });
    } catch (error) {
      lastError = error;
      if (!(error instanceof FnosApiError) || !RETRYABLE_ERRNOS.has(error.errno)) throw error;
    }
  }
  throw lastError;
}

export async function listDirectory(client, dir) {
  const apiPath = toFileApiPath(dir);
  const response = await client.request('file.ls', { path: apiPath }, { timeout: 12000 });
  const files = Array.isArray(response.files) ? response.files : [];
  return files
    .filter((file) => file && file.dir)
    .map((file) => ({
      name: String(file.name),
      size: file.size ?? null,
      mtime: file.btim || file.mtim || null,
      volume: file.v ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

export async function getServerInfo(client) {
  const [storage, host] = await Promise.all([
    getUserStorage(client).catch(() => []),
    getHostInfo(client).catch(() => ({ hostName: '', trimVersion: '' })),
  ]);
  return { storage, ...host };
}

