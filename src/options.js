import { $, $all, el, icon, send, setBusy, toast } from './ui/shared.js';
import { normalizeEndpoint } from './common/settings.js';
import { DirBrowser } from './ui/dir-browser.js';

const state = {
  settings: null,
  hasPassword: false,
  dirBrowser: null,
  roots: [],
  uid: null,
  logs: [],
  confirmClearAuth: false,
};

for (const node of $all('[data-icon]')) {
  node.append(icon(node.dataset.icon, Number(node.dataset.size) || 16));
}

const manifest = chrome.runtime.getManifest();
$('#version').textContent = `v${manifest.version}`;
$('#footVersion').textContent = `v${manifest.version} · 本地运行，无第三方服务`;

init();

async function init() {
  bindEvents();
  await loadSettings();
  await loadLogs();
  setInterval(() => {
    if (document.visibilityState === 'visible') loadLogs(true);
  }, 3000);
}

/* ------------------------------------------------------------------ settings --- */

async function loadSettings() {
  try {
    const info = await send('settings:get');
    state.settings = info.settings;
    state.hasPassword = info.hasPassword;
    state.uid = info.uid;
    applySettings(info.settings);
    updatePasswordHint();
    if (info.hasAuth) updateBadge('已保存登录', 'ok');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function applySettings(settings) {
  $('#host').value = settings.host || '';
  $('#port').value = settings.port || 5666;
  $('#scheme').value = settings.scheme === 'https' ? 'https' : 'http';
  $('#username').value = settings.username || '';
  $('#saveDir').value = settings.saveDir || '';
  $('#rememberPassword').checked = !!settings.rememberPassword;
  $('#notify').checked = settings.notify !== false;
  $('#addContextMenu').checked = settings.addContextMenu !== false;
}

function updatePasswordHint() {
  const field = $('#password');
  if (state.hasPassword) {
    field.placeholder = '已保存密码，留空表示不修改';
    $('#passwordHint').textContent = '已保存密码。输入新密码可更新；密码只保存在本机浏览器中。';
  } else {
    field.placeholder = '飞牛账号密码';
    $('#passwordHint').textContent = '仅保存在本机浏览器，用于自动登录。';
  }
}

function updateBadge(text, kind) {
  const badge = $('#connBadge');
  badge.textContent = text;
  badge.className = `chip ${kind || ''}`.trim();
}

function bindEvents() {
  $('#saveButton').addEventListener('click', () => saveAll({ test: false }));
  $('#testButton').addEventListener('click', () => saveAll({ test: true }));
  $('#clearAuthButton').addEventListener('click', clearAuth);
  $('#browseButton').addEventListener('click', openDirPicker);
  $('#dirClose').addEventListener('click', closeDirPicker);
  $('#dirModal').addEventListener('click', (event) => {
    if (event.target === $('#dirModal')) closeDirPicker();
  });

  $('#host').addEventListener('blur', () => {
    const raw = $('#host').value.trim();
    if (!raw) return;
    const endpoint = normalizeEndpoint(raw, $('#port').value, $('#scheme').value);
    $('#host').value = endpoint.host;
    $('#scheme').value = endpoint.scheme;
    $('#port').value = endpoint.port;
  });

  $('#scheme').addEventListener('change', () => {
    const port = Number($('#port').value);
    if (!port || port === 5666 || port === 5667) {
      $('#port').value = $('#scheme').value === 'https' ? 5667 : 5666;
    }
  });

  $('#notify').addEventListener('change', () => quickSave({ notify: $('#notify').checked }));
  $('#addContextMenu').addEventListener('change', () =>
    quickSave({ addContextMenu: $('#addContextMenu').checked }),
  );

  $('#refreshLogs').addEventListener('click', () => loadLogs(false));
  $('#copyLogs').addEventListener('click', copyLogs);
  $('#clearLogs').addEventListener('click', clearLogs);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDirPicker();
  });
}

function collectSettings() {
  let endpoint = normalizeEndpoint($('#host').value, $('#port').value, $('#scheme').value);
  const patch = {
    scheme: endpoint.scheme,
    host: endpoint.host,
    port: endpoint.port,
    username: $('#username').value.trim(),
    saveDir: $('#saveDir').value.trim(),
    rememberPassword: $('#rememberPassword').checked,
    notify: $('#notify').checked,
    addContextMenu: $('#addContextMenu').checked,
  };
  const password = $('#password').value;
  if (password) patch.password = password;
  return patch;
}

async function saveAll({ test }) {
  const patch = collectSettings();
  if (!patch.host) {
    toast('请填写飞牛 NAS 的地址', 'error');
    $('#host').focus();
    return;
  }
  if (!patch.username) {
    toast('请填写飞牛账号', 'error');
    $('#username').focus();
    return;
  }
  if (!patch.port || patch.port < 1 || patch.port > 65535) {
    toast('端口号不正确', 'error');
    $('#port').focus();
    return;
  }

  const button = test ? $('#testButton') : $('#saveButton');
  setBusy(button, true);
  try {
    const result = await send('settings:save', { patch });
    state.settings = result.settings;
    state.hasPassword = result.hasPassword;
    $('#password').value = '';
    updatePasswordHint();
    applySettings(result.settings);
    toast('设置已保存', 'success');

    if (test) {
      await runTest();
    } else if (!result.hasAuth) {
      updateBadge('未登录', '');
      showTestResult(
        false,
        '设置已保存',
        ['如果这是第一次配置，建议点击「测试连接」验证地址和账号。'],
      );
    }
  } catch (error) {
    toast(error.message, 'error');
    if (test) showTestResult(false, '保存失败', [error.message]);
  } finally {
    setBusy(button, false);
  }
}

async function quickSave(patch) {
  try {
    await send('settings:save', { patch });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function runTest() {
  const result = $('#testResult');
  result.hidden = false;
  result.className = 'test-result';
  result.textContent = '正在连接飞牛…';
  updateBadge('连接中', 'waiting');
  try {
    const info = await send('settings:test');
    updateBadge('连接成功', 'done');
    showTestResult(true, '连接成功', [
      `主机：${info.hostName || '—'}`,
      `系统：${info.version || '—'}`,
      `存储空间：${info.storage && info.storage.length ? info.storage.map((s) => `vol${s.id}`).join('、') : '—'}`,
      `默认下载目录：${info.defaultDir || '未获取到（可在下方手动填写）'}`,
    ]);
    if (info.defaultDir && !$('#saveDir').value) {
      $('#saveDir').value = info.defaultDir;
      await quickSave({ saveDir: info.defaultDir });
    }
  } catch (error) {
    updateBadge('连接失败', 'error');
    showTestResult(false, '连接失败', [error.message]);
  }
}

function showTestResult(ok, title, lines) {
  const box = $('#testResult');
  box.hidden = false;
  box.className = `test-result${ok ? '' : ' error'}`;
  box.textContent = '';
  box.append(el('strong', null, `${ok ? '✓' : '✗'} ${title}`));
  for (const line of lines) box.append(el('p', null, line));
}

async function clearAuth() {
  const button = $('#clearAuthButton');
  if (!state.confirmClearAuth) {
    state.confirmClearAuth = true;
    button.textContent = '再次点击确认清除';
    button.classList.add('danger');
    setTimeout(() => {
      state.confirmClearAuth = false;
      button.textContent = '清除登录状态';
      button.classList.remove('danger');
    }, 4000);
    return;
  }
  state.confirmClearAuth = false;
  button.textContent = '清除登录状态';
  button.classList.remove('danger');
  try {
    await send('settings:clear-auth');
    state.hasPassword = false;
    updatePasswordHint();
    updateBadge('已清除', '');
    toast('登录状态与保存的密码已清除', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* -------------------------------------------------------------------- folder --- */

async function openDirPicker() {
  $('#dirModal').classList.add('open');
  if (!state.dirBrowser) {
    try {
      const { roots, uid } = await send('fs:roots');
      state.roots = roots || [];
      state.uid = uid;
    } catch (error) {
      toast(error.message, 'error');
      state.roots = state.uid ? [`/vol1/${state.uid}`] : [];
    }
    if (!state.roots.length && state.uid) state.roots = [`/vol1/${state.uid}`];
    state.dirBrowser = new DirBrowser({
      container: $('#dirBrowser'),
      roots: state.roots,
      uid: state.uid,
      initialPath: $('#saveDir').value.trim(),
      onSelect: selectDir,
    });
  }
  state.dirBrowser.open($('#saveDir').value.trim() || state.roots[0] || '');
}

function closeDirPicker() {
  $('#dirModal').classList.remove('open');
}

async function selectDir(dir) {
  $('#saveDir').value = dir;
  closeDirPicker();
  try {
    await quickSave({ saveDir: dir });
    toast('默认保存目录已更新', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------------------------------------------------------------------- logs --- */

async function loadLogs(silent) {
  try {
    const { logs } = await send('logs:get');
    state.logs = logs || [];
    renderLogs();
  } catch (error) {
    if (!silent) toast(error.message, 'error');
  }
}

function renderLogs() {
  const view = $('#logView');
  if (!state.logs.length) {
    view.textContent = '暂无日志';
    return;
  }
  const lines = state.logs.map((entry) => {
    const time = new Date(entry.time).toLocaleTimeString('zh-CN', { hour12: false });
    const arrow = entry.direction === '→' ? '→' : entry.direction === '·' ? '·' : '←';
    return `[${time}] ${arrow} ${entry.text}`;
  });
  view.textContent = lines.join('\n');
  view.scrollTop = view.scrollHeight;
}

async function copyLogs() {
  if (!state.logs.length) {
    toast('没有可复制的日志');
    return;
  }
  const text = state.logs
    .map((entry) => `${entry.time} ${entry.direction} ${entry.text}`)
    .join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('日志已复制', 'success');
  } catch {
    toast('复制失败，请手动选择日志内容', 'error');
  }
}

async function clearLogs() {
  try {
    await send('logs:clear');
    state.logs = [];
    renderLogs();
    toast('日志已清空', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}
