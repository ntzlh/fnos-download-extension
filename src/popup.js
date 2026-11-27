import {
  $,
  $all,
  el,
  formatBytes,
  formatSpeed,
  icon,
  isRestrictedPage,
  isSendableUrl,
  send,
  setBusy,
  toast,
} from './ui/shared.js';
import { DirBrowser } from './ui/dir-browser.js';

const STATE_LABELS = {
  downloading: '下载中',
  paused: '已暂停',
  done: '已完成',
  error: '出错',
  waiting: '等待中',
  checking: '校验中',
  unknown: '进行中',
};

const state = {
  settings: null,
  hasPassword: false,
  hasAuth: false,
  uid: null,
  saveDir: '',
  tab: null,
  tasks: [],
  online: false,
  roots: [],
  dirBrowser: null,
  retryAfterLogin: null,
  pollTimer: null,
  sending: false,
};

let pendingDelete = null;
let pendingDeleteTimer = null;

/* -------------------------------------------------------------------- icons --- */

for (const node of $all('[data-icon]')) {
  node.append(icon(node.dataset.icon, Number(node.dataset.size) || 16));
}

/* -------------------------------------------------------------------- init --- */

async function init() {
  bindEvents();
  try {
    const info = await send('settings:get');
    state.settings = info.settings;
    state.hasPassword = info.hasPassword;
    state.hasAuth = info.hasAuth;
    state.uid = info.uid;
    state.saveDir = info.settings.saveDir || '';

    if (!info.settings.host || !info.settings.username) {
      showSetup();
      return;
    }
    $('#main').hidden = false;
    renderDir();
    await loadPageInfo();
    await connect();
    startPolling();
  } catch (error) {
    $('#main').hidden = false;
    showBanner(error.message, '打开设置', () => send('ui:open-options'));
  }
}

function bindEvents() {
  $('#setupButton').addEventListener('click', () => send('ui:open-options'));
  $('#openOptions').addEventListener('click', () => send('ui:open-options'));
  $('#openNas').addEventListener('click', async () => {
    try {
      await send('ui:open-nas');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#changeDir').addEventListener('click', openDirPicker);
  $('#dirButton').addEventListener('click', openDirPicker);
  $('#dirClose').addEventListener('click', closeDirPicker);
  $('#dirModal').addEventListener('click', (event) => {
    if (event.target === $('#dirModal')) closeDirPicker();
  });

  $('#sendPage').addEventListener('click', () => {
    if (state.tab && state.tab.url) sendUrl(state.tab.url, $('#sendPage'));
  });
  $('#sendUrl').addEventListener('click', () => submitInput());
  $('#urlInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitInput();
    }
  });

  $('#refreshTasks').addEventListener('click', () => loadTasks(false));

  $('#pwdClose').addEventListener('click', closePwd);
  $('#pwdModal').addEventListener('click', (event) => {
    if (event.target === $('#pwdModal')) closePwd();
  });
  $('#pwdForm').addEventListener('submit', submitPassword);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeDirPicker();
      closePwd();
    }
  });
}

function showSetup() {
  $('#setupCard').hidden = false;
  $('#main').hidden = true;
  setConn('尚未配置', 'idle');
}

/* --------------------------------------------------------------- connection --- */

function setConn(text, status) {
  $('#connText').textContent = text;
  const dot = $('#connDot');
  dot.classList.remove('online', 'offline');
  if (status) dot.classList.add(status);
}

function showBanner(text, actionLabel, handler, type = 'warn') {
  const banner = $('#banner');
  banner.hidden = false;
  banner.classList.toggle('error', type === 'error');
  $('#bannerText').textContent = text;
  const action = $('#bannerAction');
  if (actionLabel && handler) {
    action.hidden = false;
    action.textContent = actionLabel;
    action.onclick = handler;
  } else {
    action.hidden = true;
    action.onclick = null;
  }
}

function hideBanner() {
  $('#banner').hidden = true;
}

async function connect() {
  hideBanner();
  setConn('正在连接飞牛…', '');
  try {
    const result = await send('download:tasks');
    state.online = true;
    setConn(`已连接 · ${state.settings.host}`, 'online');
    renderTasks(result);
    await ensureSaveDir();
  } catch (error) {
    handleConnectError(error);
  }
}

function handleConnectError(error, retry = connect) {
  state.online = false;
  const code = error && error.code;
  if (code === 'AUTH_REQUIRED') {
    setConn('需要登录', 'offline');
    showBanner('登录状态已失效，请输入飞牛密码重新连接。', '输入密码', () =>
      openPwd('请输入飞牛密码以继续。', retry),
    );
    return;
  }
  if (code === 'NOT_CONFIGURED') {
    showSetup();
    return;
  }
  setConn('连接失败', 'offline');
  showBanner(error.message || '无法连接飞牛', '重试', retry, 'error');
}

async function ensureSaveDir() {
  if (state.saveDir) {
    renderDir();
    return;
  }
  try {
    const { dir } = await send('download:default-dir');
    if (dir) {
      state.saveDir = dir;
      renderDir();
    }
  } catch {
    /* the banner from connect() already explains connection problems */
  }
}

/* ------------------------------------------------------------------ page tab --- */

async function loadPageInfo() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.tab = tab || null;
  } catch {
    state.tab = null;
  }
  const tab = state.tab;
  const url = (tab && tab.url) || '';
  const title = (tab && tab.title) || '当前页面';
  $('#pageTitle').textContent = title;
  $('#pageUrl').textContent = url || '—';

  const button = $('#sendPage');
  const label = $('#sendPageLabel');
  if (!url || isRestrictedPage(url) || !isSendableUrl(url)) {
    button.disabled = true;
    button.title = '当前页面不支持发送（仅支持 http/https/ftp 页面）';
    if (label) label.textContent = '当前页面不支持发送';
  }
}

/* -------------------------------------------------------------------- tasks --- */

function renderTasks(payload) {
  const list = $('#taskList');
  list.textContent = '';
  const tasks = (payload && payload.tasks) || [];
  state.tasks = tasks;
  $('#taskCount').textContent = tasks.length ? `${tasks.length} 个` : '';

  if (payload && payload.unrecognized) {
    const box = el('div', 'task-unrecognized');
    box.append(
      el('p', null, '已连接飞牛，但当前系统版本的任务列表格式无法识别。'),
      el('p', null, '你仍然可以正常发送下载任务，也可以在飞牛「下载」中查看进度。'),
    );
    list.append(box);
    return;
  }
  if (!tasks.length) {
    list.append(el('div', 'task-empty', '暂无下载任务，从上方发送第一个链接吧'));
    return;
  }

  for (const task of tasks.slice(0, 8)) {
    list.append(renderTask(task));
  }
}

function renderTask(task) {
  const item = el('div', 'task');
  item.dataset.id = task.id;

  const top = el('div', 'task-top');
  top.append(el('span', 'task-name', task.name));
  const chip = el('span', `chip ${task.stateKey}`, task.stateText || STATE_LABELS[task.stateKey] || '进行中');
  top.append(chip);
  item.append(top);

  const progress = el('div', 'progress');
  const fill = el('i');
  if (task.progress == null && task.stateKey === 'downloading') {
    progress.classList.add('indeterminate');
    fill.style.width = '40%';
  } else {
    fill.style.width = `${task.progress == null ? 0 : task.progress}%`;
  }
  if (task.stateKey === 'done') progress.classList.add('done');
  if (task.stateKey === 'error') progress.classList.add('error');
  progress.append(fill);
  item.append(progress);

  const meta = el('div', 'task-meta');
  const left = el('span', 'grow');
  const parts = [];
  if (task.progress != null) parts.push(`${Math.round(task.progress)}%`);
  if (task.size) {
    parts.push(
      task.downloaded ? `${formatBytes(task.downloaded)} / ${formatBytes(task.size)}` : formatBytes(task.size),
    );
  }
  if (task.stateKey === 'error' && task.error) parts.push(task.error);
  left.textContent = parts.join(' · ') || task.stateText || '';
  meta.append(left);

  if (task.speed) meta.append(el('span', null, formatSpeed(task.speed)));

  const actions = el('div', 'task-actions');
  if (task.rawId != null) {
    if (task.stateKey === 'downloading' || task.stateKey === 'waiting' || task.stateKey === 'checking') {
      actions.append(actionButton('pause', '暂停', 'pause'));
    } else if (task.stateKey === 'paused') {
      actions.append(actionButton('play', '继续', 'resume'));
    }
    if (task.stateKey === 'error') {
      actions.append(actionButton('refresh', '重试', 'retry'));
    }
    const remove = actionButton('trash', '删除任务', 'delete');
    remove.classList.add('danger');
    remove.addEventListener('click', () => handleDelete(task, remove));
    actions.append(remove);
  }
  meta.append(actions);
  item.append(meta);
  return item;
}

function actionButton(iconName, title, action) {
  const button = el('button', 'icon-btn');
  button.type = 'button';
  button.title = title;
  button.append(icon(iconName, 14));
  button.addEventListener('click', () => runTaskAction(button, action));
  button.dataset.action = action;
  return button;
}

async function runTaskAction(button, action) {
  const taskId = button.closest('.task') && button.closest('.task').dataset.id;
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  button.disabled = true;
  try {
    await send('download:action', { action, id: task.rawId });
    toast(action === 'pause' ? '已暂停' : action === 'resume' ? '已继续' : '已提交', 'success');
    setTimeout(() => loadTasks(true), 500);
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
  }
}

function handleDelete(task, button) {
  if (pendingDelete && pendingDelete.id === task.id) {
    clearTimeout(pendingDeleteTimer);
    pendingDelete = null;
    button.disabled = true;
    send('download:action', { action: 'delete', id: task.rawId })
      .then(() => {
        toast('任务已删除', 'success');
        setTimeout(() => loadTasks(true), 500);
      })
      .catch((error) => {
        toast(error.message, 'error');
        button.disabled = false;
      });
    return;
  }

  pendingDelete = { id: task.id };
  button.classList.add('danger');
  button.title = '再次点击确认删除';
  button.replaceChildren(icon('check', 14));
  toast('再次点击删除按钮确认（不会删除已下载文件）');
  if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
  pendingDeleteTimer = setTimeout(() => {
    pendingDelete = null;
    button.title = '删除任务';
    button.replaceChildren(icon('trash', 14));
  }, 3000);
}

async function loadTasks(silent) {
  if (state.sending) return;
  if (!silent) $('#refreshTasks').classList.add('busy');
  try {
    const result = await send('download:tasks');
    state.online = true;
    setConn(`已连接 · ${state.settings.host}`, 'online');
    hideBanner();
    renderTasks(result);
    await ensureSaveDir();
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      state.online = false;
      setConn('需要登录', 'offline');
      showBanner('登录状态已失效，请输入飞牛密码重新连接。', '输入密码', () =>
        openPwd('请输入飞牛密码以继续。', () => loadTasks(false)),
      );
    } else if (!silent) {
      handleConnectError(error);
    }
  } finally {
    $('#refreshTasks').classList.remove('busy');
  }
}

function startPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && state.online && !$('#pwdModal').classList.contains('open')) {
      loadTasks(true);
    }
  }, 6000);
}

/* ------------------------------------------------------------------- sending --- */

function submitInput() {
  const input = $('#urlInput');
  const value = input.value.trim();
  if (!value) {
    toast('请先粘贴链接', 'error');
    input.focus();
    return;
  }
  sendUrl(value, $('#sendUrl'));
}

async function sendUrl(url, button) {
  if (state.sending) return false;
  if (!isSendableUrl(url)) {
    toast('不支持的链接，仅支持 http/https/ftp/magnet/ed2k/thunder', 'error');
    return false;
  }
  if (!state.saveDir) await ensureSaveDir();
  state.sending = true;
  setBusy(button, true);
  try {
    const result = await send('download:add', { url, dir: state.saveDir });
    const input = $('#urlInput');
    if (input && input.value.trim() === url) input.value = '';
    toast(result.duplicate ? '该任务已存在' : `已发送到飞牛 · ${result.dir}`, 'success');
    setTimeout(() => loadTasks(true), 700);
    return true;
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      openPwd('需要登录飞牛后继续发送。', () => {
        sendUrl(url, button);
      });
    } else {
      toast(error.message, 'error');
    }
    return false;
  } finally {
    state.sending = false;
    setBusy(button, false);
  }
}

/* -------------------------------------------------------------- dir picker --- */

function renderDir() {
  const path = state.saveDir || '未选择保存目录';
  $('#dirPath').textContent = path;
  $('#dirPath').title = state.saveDir;
}

async function openDirPicker() {
  $('#dirModal').classList.add('open');
  if (!state.dirBrowser) {
    try {
      const { roots, uid } = await send('fs:roots');
      state.roots = roots || [];
      if (uid) state.uid = uid;
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') {
        closeDirPicker();
        openPwd('选择目录前需要先登录飞牛。', () => openDirPicker());
        return;
      }
      toast(error.message, 'error');
      state.roots = state.uid ? [`/vol1/${state.uid}`] : [];
    }
    state.dirBrowser = new DirBrowser({
      container: $('#dirBrowser'),
      roots: state.roots,
      uid: state.uid,
      initialPath: state.saveDir,
      onSelect: selectDir,
    });
  }
  state.dirBrowser.uid = state.uid;
  state.dirBrowser.render();
  state.dirBrowser.open(state.saveDir || state.roots[0] || '');
}

function closeDirPicker() {
  $('#dirModal').classList.remove('open');
}

async function selectDir(dir) {
  state.saveDir = dir;
  renderDir();
  closeDirPicker();
  try {
    await send('settings:save', { patch: { saveDir: dir } });
    toast(`保存目录已设为 ${dir}`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ----------------------------------------------------------------- password --- */

function openPwd(hint, retry) {
  state.retryAfterLogin = retry || null;
  const username = state.settings && state.settings.username ? `（账号 ${state.settings.username}）` : '';
  $('#pwdHint').textContent = `${hint || '请输入飞牛账号密码以继续。'}${username}`;
  $('#pwdRemember').checked = !!(state.settings && state.settings.rememberPassword);
  $('#pwdInput').value = '';
  $('#pwdModal').classList.add('open');
  setTimeout(() => $('#pwdInput').focus(), 50);
}

function closePwd() {
  $('#pwdModal').classList.remove('open');
  $('#pwdInput').value = '';
  state.retryAfterLogin = null;
}

async function submitPassword(event) {
  event.preventDefault();
  const password = $('#pwdInput').value;
  if (!password) {
    toast('请输入密码', 'error');
    return;
  }
  const remember = $('#pwdRemember').checked;
  const button = $('#pwdSubmit');
  setBusy(button, true);
  try {
    await send('settings:save', { patch: { password, rememberPassword: remember } });
    state.hasPassword = true;
    if (state.settings) state.settings.rememberPassword = remember;
    const retry = state.retryAfterLogin;
    $('#pwdModal').classList.remove('open');
    state.retryAfterLogin = null;
    toast('登录成功', 'success');
    if (retry) await retry();
    else await connect();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    setBusy(button, false);
  }
}

init();
