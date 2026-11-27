/**
 * A small directory browser used by both the popup and the options page.
 * Directories are read through the background worker (fnOS `file.ls`).
 */

import { el, icon, send } from './shared.js';

export class DirBrowser {
  constructor({ container, initialPath = '', roots = [], uid = null, onSelect } = {}) {
    this.container = container;
    this.roots = roots.filter(Boolean);
    this.currentPath = initialPath || this.roots[0] || '';
    this.uid = uid;
    this.onSelect = onSelect || (() => {});
    this.loading = false;
    this.error = '';
    this.entries = [];
    this.volumeSelect = null;
    this.#build();
  }

  #build() {
    this.container.classList.add('dir-browser');
    this.container.textContent = '';

    const toolbar = el('div', 'dir-toolbar');
    this.upButton = el('button', 'icon-btn');
    this.upButton.type = 'button';
    this.upButton.title = '上一级';
    this.upButton.append(icon('back', 16));
    this.upButton.addEventListener('click', () => this.goUp());

    this.volumeSelect = el('select', 'select dir-volume');
    this.volumeSelect.addEventListener('change', () => this.load(this.volumeSelect.value));
    for (const root of this.roots) {
      const option = el('option', null, root.replace(/^\/vol(\d+)\/\d+$/, '存储空间 $1'));
      option.value = root;
      this.volumeSelect.append(option);
    }
    this.volumeSelect.hidden = this.roots.length < 2;

    const refresh = el('button', 'icon-btn');
    refresh.type = 'button';
    refresh.title = '刷新';
    refresh.append(icon('refresh', 16));
    refresh.addEventListener('click', () => this.load(this.currentPath));

    this.crumbs = el('div', 'dir-crumbs');
    toolbar.append(this.upButton, this.volumeSelect, this.crumbs, refresh);

    this.list = el('div', 'dir-list');
    this.footer = el('div', 'dir-foot');
    this.selectionLabel = el('span', 'current-path');
    this.confirmButton = el('button', 'btn primary', '使用此目录');
    this.confirmButton.type = 'button';
    this.confirmButton.addEventListener('click', () => {
      if (this.currentPath) this.onSelect(this.currentPath);
    });
    this.footer.append(this.selectionLabel, this.confirmButton);

    this.container.append(toolbar, this.list, this.footer);
    this.render();
  }

  get depth() {
    return this.currentPath.split('/').filter(Boolean).length;
  }

  async open(path) {
    const target = path || this.currentPath || this.roots[0] || '';
    await this.load(target);
  }

  async goUp() {
    const segments = this.currentPath.split('/').filter(Boolean);
    if (segments.length <= 2) return;
    segments.pop();
    await this.load(`/${segments.join('/')}`);
  }

  async load(path) {
    if (this.loading) return;
    const target = path || '';
    this.loading = true;
    this.error = '';
    this.render();
    try {
      const entries = await send('fs:list', { path: target });
      this.currentPath = target;
      this.entries = entries;
    } catch (error) {
      this.error = error.message || '无法读取目录';
      this.entries = [];
    } finally {
      this.loading = false;
      this.render();
    }
  }

  render() {
    this.crumbs.textContent = '';
    const segments = this.currentPath.split('/').filter(Boolean);
    if (!segments.length) {
      this.crumbs.append(el('span', 'crumb current', '请选择存储空间'));
    }
    segments.forEach((segment, index) => {
      if (index > 0) this.crumbs.append(el('span', 'crumb-sep', '/'));
      const isUserRoot = this.uid != null && segment === String(this.uid);
      const label = isUserRoot ? '我的文件' : segment;
      if (index === 0) {
        // "vol1" alone is not a browsable path; keep it as a static label.
        this.crumbs.append(el('span', 'crumb crumb-static', label));
        return;
      }
      const crumb = el('button', 'crumb', label);
      crumb.type = 'button';
      crumb.title = `/${segments.slice(0, index + 1).join('/')}`;
      crumb.addEventListener('click', () =>
        this.load(`/${segments.slice(0, index + 1).join('/')}`),
      );
      if (index === segments.length - 1) crumb.classList.add('current');
      this.crumbs.append(crumb);
    });

    this.upButton.disabled = this.depth <= 2 || this.loading;
    this.volumeSelect.value = this.roots.find((root) => this.currentPath.startsWith(root)) || this.roots[0] || '';
    this.selectionLabel.textContent = this.currentPath || '未选择目录';
    this.confirmButton.disabled = !this.currentPath || this.loading;

    this.list.textContent = '';
    if (this.loading) {
      const loading = el('div', 'dir-loading');
      loading.append(el('span', 'spinner dark'), el('span', null, '正在读取目录…'));
      this.list.append(loading);
      return;
    }
    if (this.error) {
      const box = el('div', 'dir-error');
      box.append(icon('alert', 18), el('p', null, this.error));
      const retry = el('button', 'btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', () => this.load(this.currentPath));
      box.append(retry);
      this.list.append(box);
      return;
    }
    if (!this.entries.length) {
      this.list.append(el('div', 'empty', '这个目录下没有子文件夹'));
      return;
    }
    for (const entry of this.entries) {
      const row = el('button', 'dir-row');
      row.type = 'button';
      const name = el('span', 'dir-name', entry.name);
      row.append(icon('folder', 18, 'dir-icon'), name, icon('chevron', 14, 'dir-chevron'));
      row.addEventListener('click', () => this.load(`${this.currentPath}/${entry.name}`));
      this.list.append(row);
    }
  }
}
