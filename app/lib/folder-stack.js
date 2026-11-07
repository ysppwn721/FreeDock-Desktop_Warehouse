'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const PAGE_SIZE = 48;
const ENTRY_LIMIT = 2048;
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

// Read only on demand. No watchers, thumbnails or retained directory snapshots.
function createFolderStack({ pins, readShortcut, openPath }) {
  function pinned(pin) {
    return typeof pin === 'string' && path.isAbsolute(pin) && pins().some(p => path.normalize(p).toLowerCase() === path.normalize(pin).toLowerCase());
  }
  async function rootFor(pin) {
    if (!pinned(pin)) throw new Error('此文件夹已取消固定，请重新拖入 Dock');
    let target = pin;
    if (path.extname(pin).toLowerCase() === '.lnk') {
      try { target = readShortcut(pin).target; } catch (_) { return null; }
    }
    if (typeof target !== 'string' || !path.isAbsolute(target)) return null;
    try {
      if (!(await fs.stat(target)).isDirectory()) return null;
      return await fs.realpath(target);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    }
  }
  async function checked(pin, requested) {
    const root = await rootFor(pin);
    if (!root) throw new Error('文件夹已移动或删除');
    if (requested != null && (typeof requested !== 'string' || !path.isAbsolute(requested))) throw new Error('无效的文件路径');
    const target = await fs.realpath(requested || root);
    const relative = path.relative(root, target);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('此链接指向堆栈以外的位置，请在资源管理器中打开');
    return { root, target };
  }
  async function list(pin, requested, page = 0) {
    const { root, target } = await checked(pin, requested);
    if (!(await fs.stat(target)).isDirectory()) throw new Error('该位置不是文件夹');
    const entries = [];
    let truncated = false;
    const directory = await fs.opendir(target);
    for await (const entry of directory) {
      if (entries.length >= ENTRY_LIMIT) { truncated = true; break; }
      entries.push({ name: entry.name, path: path.join(target, entry.name), directory: entry.isDirectory(),
        extension: path.extname(entry.name).slice(1).toLowerCase().slice(0, 8) });
    }
    entries.sort((a, b) => Number(b.directory) - Number(a.directory) || collator.compare(a.name, b.name));
    const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    page = Math.min(pages - 1, Math.max(0, Number.isSafeInteger(page) ? page : 0));
    return { ok: true, root, directory: target, name: path.basename(target) || target,
      parent: target === root ? null : path.dirname(target), page, pages, total: entries.length, truncated,
      entries: entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) };
  }
  async function open(pin, requested, explorer = false) {
    const { target } = await checked(pin, requested);
    const directory = (await fs.stat(target)).isDirectory();
    if (directory && !explorer) return { ok: true, directory: target };
    if (explorer && !directory) throw new Error('请选择文件夹');
    const error = await openPath(target);
    return error ? { ok: false, error } : { ok: true };
  }
  return { rootFor, list, open };
}

module.exports = { createFolderStack, PAGE_SIZE, ENTRY_LIMIT };
