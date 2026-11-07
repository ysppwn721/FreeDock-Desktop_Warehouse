'use strict';

// Shares the Dock renderer and its popover window. Closing drops all entries.
window.createFolderStackUI = function (api, dock, changed, dismiss, reveal) {
  var panel = document.getElementById('folderStack');
  var entries = document.getElementById('stackEntries');
  var status = document.getElementById('stackStatus');
  var title = document.getElementById('stackTitle');
  var back = document.getElementById('stackBack');
  var prev = document.getElementById('stackPrev');
  var next = document.getElementById('stackNext');
  var explorer = document.getElementById('stackExplorer');
  var request = 0, pin = '', trigger = null, data = null, loading = false, view = 'grid';
  var folderIcon = '<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="#7fbddd" d="M3 9a3 3 0 0 1 3-3h7l3 3h10a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z"/><path fill="#adddef" d="M3 13h26v11a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z"/></svg>';
  var fileIcon = '<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="#f8fdff" stroke="#8fb9d2" d="M8 3h11l7 7v18H8z"/><path fill="#c1e0ef" d="M19 3v8h7"/><path stroke="#92bcd4" d="M12 16h10m-10 4h10m-10 4h7"/></svg>';

  function isOpen() { return !!pin; }
  function layout() {
    if (!pin) return;
    var anchor = trigger && trigger.isConnected ? trigger.getBoundingClientRect() : dock.getBoundingClientRect();
    var bounds = dock.getBoundingClientRect();
    var width = Math.max(0, Math.min(490, innerWidth - 16));
    var left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - width / 2, innerWidth - width - 8));
    panel.style.left = (left - bounds.left - dock.clientLeft) + 'px';
    panel.style.width = width + 'px';
    panel.style.bottom = (dock.clientHeight + 12) + 'px';
    panel.style.maxHeight = Math.max(0, Math.min(510, bounds.top - 24)) + 'px';
    changed();
  }
  function close() {
    request++;
    pin = ''; data = null; trigger = null; loading = false;
    panel.classList.remove('open');
    panel.removeAttribute('aria-busy');
    entries.replaceChildren();
    status.textContent = ''; title.textContent = ''; title.removeAttribute('title');
  }
  function leave() {
    var returnTo = trigger;
    dismiss();
    if (returnTo && returnTo.isConnected) returnTo.focus({ preventScroll: true });
  }
  function focusEntry(index) {
    var buttons = entries.querySelectorAll('.stack-entry');
    if (!buttons.length) { back.focus({ preventScroll: true }); return; }
    index = Math.max(0, Math.min(buttons.length - 1, index));
    buttons[index].focus({ preventScroll: true });
    buttons[index].scrollIntoView({ block: 'nearest' });
  }
  function busy(on) {
    loading = on;
    panel.setAttribute('aria-busy', String(on));
    entries.querySelectorAll('button').forEach(function (button) { button.disabled = on; });
    back.disabled = on || !data || !data.parent;
    prev.disabled = on || !data || data.page === 0;
    next.disabled = on || !data || data.page >= data.pages - 1;
    explorer.disabled = on || !data;
  }
  async function openEntry(entry) {
    if (loading || !pin) return;
    if (entry.directory) { load(entry.path, 0); return; }
    var token = ++request;
    busy(true); status.textContent = '正在打开…';
    try {
      var result = await api.folderOpen(pin, entry.path, false);
      if (token !== request || !pin) return;
      if (!result || !result.ok) throw new Error(result && result.error || '无法打开此文件');
      if (result.directory) { load(result.directory, 0); return; }
      dismiss();
    } catch (error) {
      if (token !== request || !pin) return;
      busy(false); status.textContent = error.message;
    }
  }
  function render() {
    entries.replaceChildren();
    title.textContent = data.name;
    title.title = data.directory;
    data.entries.forEach(function (entry) {
      var button = document.createElement('button');
      button.type = 'button'; button.className = 'stack-entry'; button.title = entry.name;
      var icon = document.createElement('span'); icon.className = 'stack-icon';
      icon.innerHTML = entry.directory ? folderIcon : fileIcon;
      var label = document.createElement('span'); label.className = 'stack-name'; label.textContent = entry.name;
      var kind = document.createElement('small'); kind.className = 'stack-kind';
      kind.textContent = entry.directory ? '文件夹' : entry.extension.toUpperCase() || '文件';
      button.append(icon, label, kind);
      button.addEventListener('click', function () { openEntry(entry); });
      entries.appendChild(button);
    });
    status.textContent = data.total ? (data.truncated ? '仅显示前 ' : '共 ') + data.total + ' 项 · ' + (data.page + 1) + ' / ' + data.pages + ' 页' + (data.truncated ? '，更多内容请在资源管理器查看' : '') : '此文件夹为空';
    busy(false); layout();
  }
  async function load(directory, page) {
    if (!pin) return;
    var token = ++request;
    busy(true); status.textContent = '正在读取文件夹…';
    try {
      var result = await api.folderList(pin, directory, page);
      if (token !== request || !pin) return;
      if (!result || !result.ok) throw new Error(result && result.error || '无法读取文件夹');
      data = result; render(); focusEntry(0);
    } catch (error) {
      if (token !== request || !pin) return;
      busy(false); status.textContent = error.message;
      // Keep the last successful directory available for Back/Explorer/retry.
      document.getElementById('stackRetry').focus({ preventScroll: true });
    }
  }
  function open(button, item, directory) {
    reveal(); pin = item.path; trigger = button; data = null;
    title.textContent = item.name;
    panel.classList.add('open');
    panel.classList.toggle('stack-list', view === 'list');
    layout(); load(directory, 0);
  }
  document.getElementById('stackClose').addEventListener('click', leave);
  document.getElementById('stackRetry').addEventListener('click', function () { load(data ? data.directory : undefined, data ? data.page : 0); });
  back.addEventListener('click', function () { if (data && data.parent) load(data.parent, 0); });
  prev.addEventListener('click', function () { if (data) load(data.directory, data.page - 1); });
  next.addEventListener('click', function () { if (data) load(data.directory, data.page + 1); });
  explorer.addEventListener('click', async function () {
    if (!data || loading) return;
    var token = ++request;
    busy(true);
    try {
      var result = await api.folderOpen(pin, data.directory, true);
      if (token !== request || !pin) return;
      if (!result || !result.ok) throw new Error(result && result.error || '无法打开资源管理器');
      dismiss();
    } catch (error) { if (token === request && pin) { busy(false); status.textContent = error.message; } }
  });
  panel.querySelectorAll('[data-stack-view]').forEach(function (button) {
    button.addEventListener('click', function () {
      view = button.dataset.stackView;
      panel.classList.toggle('stack-list', view === 'list');
      panel.querySelectorAll('[data-stack-view]').forEach(function (b) { b.setAttribute('aria-pressed', String(b === button)); });
      layout();
    });
  });
  panel.addEventListener('contextmenu', function (event) { event.preventDefault(); event.stopPropagation(); });
  // Consume stack navigation before the Dock's keyboard-mode handler.
  window.addEventListener('keydown', function (event) {
    if (!pin) return;
    var key = event.key;
    if (key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); leave(); return; }
    if (key === 'Backspace' || event.altKey && key === 'ArrowUp') {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!loading && data && data.parent) load(data.parent, 0);
      return;
    }
    var nodes = Array.from(entries.querySelectorAll('.stack-entry'));
    var index = nodes.indexOf(document.activeElement);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (loading) return;
    var columns = view === 'list' ? 1 : Math.max(1, getComputedStyle(entries).gridTemplateColumns.split(' ').length);
    var target = key === 'Home' ? 0 : key === 'End' ? nodes.length - 1 : index +
      (key === 'ArrowUp' ? -columns : key === 'ArrowDown' ? columns : key === 'ArrowLeft' ? -1 : 1);
    focusEntry(target);
  }, true);
  window.addEventListener('resize', layout);
  return { isOpen: isOpen, pin: function () { return pin; }, open: open, close: close, layout: layout, panel: panel };
};
