/* ===== Hyperagent: Sessions Sidebar ===== */

var sidebar = document.getElementById('sidebar');
var sessionList = document.getElementById('session-list');

// --- Context menu ---
var ctxMenu = (function() {
  var menu = document.createElement('div');
  menu.className = 'session-ctx-menu';
  menu.innerHTML =
    '<div class="session-ctx-menu-item" data-action="pin" data-testid="session-ctx-pin">Pin</div>' +
    '<div class="session-ctx-menu-item" data-action="rename">Rename</div>' +
    '<div class="session-ctx-menu-item" data-action="share" data-testid="session-ctx-share">Share...</div>' +
    '<div class="session-ctx-menu-sep"></div>' +
    '<div class="session-ctx-menu-item danger" data-action="delete">Delete</div>';
  document.body.appendChild(menu);
  var pinItem = menu.querySelector('[data-action="pin"]');

  var _target = null; // { id, el, pinned }

  menu.addEventListener('click', function(e) {
    var item = e.target.closest('.session-ctx-menu-item');
    if (!item) return;
    var action = item.getAttribute('data-action');
    if (action === 'pin' && _target) pinSession(_target.id, !_target.pinned);
    if (action === 'rename' && _target) startRename(_target.id, _target.el);
    if (action === 'share' && _target) shareSession(_target.id);
    if (action === 'delete' && _target) deleteSession(_target.id, _target.el);
    hide();
  });

  function show(x, y, sessionId, el, pinned) {
    _target = { id: sessionId, el: el, pinned: !!pinned };
    pinItem.textContent = pinned ? 'Unpin' : 'Pin';
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    menu.classList.add('visible');
    // Clamp to viewport
    var rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth) menu.style.left = (window.innerWidth - rect.width - 4) + 'px';
    if (rect.bottom > window.innerHeight) menu.style.top = (window.innerHeight - rect.height - 4) + 'px';
  }

  function hide() {
    menu.classList.remove('visible');
    _target = null;
  }

  // Dismiss on any click outside
  document.addEventListener('click', function() { hide(); });
  document.addEventListener('contextmenu', function(e) {
    if (!e.target.closest('.session-item')) hide();
  });

  return { show: show, hide: hide };
})();

// --- Rename logic ---
function startRename(sessionId, el) {
  var titleEl = el.querySelector('.session-item-title');
  if (!titleEl) return;
  var currentTitle = titleEl.textContent;
  titleEl.classList.add('renaming');

  var input = document.createElement('input');
  input.type = 'text';
  input.className = 'session-rename-input';
  input.value = currentTitle;
  // Insert into the grid's body column (after the title element)
  el.insertBefore(input, titleEl.nextSibling);
  input.focus();
  input.select();

  function commit() {
    var newTitle = input.value.trim();
    if (!newTitle) newTitle = currentTitle;
    titleEl.textContent = newTitle;
    titleEl.classList.remove('renaming');
    if (input.parentNode) input.parentNode.removeChild(input);
    if (newTitle !== currentTitle) {
      var p = pywebview.api.rename_session(sessionId, newTitle);
      if (p && typeof p.catch === 'function') {
        p.catch(function () {
          if (window.HvToast) window.HvToast.show({ variant: 'error', message: 'rename failed - session unchanged' });
        });
      }
    }
  }

  function cancel() {
    titleEl.classList.remove('renaming');
    if (input.parentNode) input.parentNode.removeChild(input);
  }

  input.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  input.addEventListener('blur', function() { commit(); });
}

// Pins or unpins a saved session, then redraws the list so pinned rows lead.
function pinSession(sessionId, pinned) {
  var a = window.pywebview && pywebview.api;
  if (!a || !a.pin_session) return;
  a.pin_session(sessionId, pinned).then(function(ok) {
    if (ok) refreshSessions();
    else if (window.HvToast) window.HvToast.error(pinned ? 'Pin failed' : 'Unpin failed');
  }).catch(function(err) {
    if (window.HvToast) window.HvToast.error('Pin failed: ' + err);
  });
}

var PIN_GLYPH = '<svg class="session-item-pin" role="img" aria-label="Pinned" data-tooltip="Pinned" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<line x1="12" x2="12" y1="17" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>';

function toggleSidebar() {
  var open = sidebar.classList.toggle('open');
  if (open && window.SidebarNav) SidebarNav.refresh();
  if (!open) sessionRecap.hide();
}

var SESSION_DAY_MS = 24 * 3600 * 1000;
var SESSION_DORMANT_DAYS = 7;
var sessionDormantOpen = false;

// Splits saved sessions into Pinned, Today, Yesterday, Earlier and Dormant (idle 7+ days, never pinned).
function groupSessions(sessions, nowMs) {
  var midnight = new Date(nowMs);
  midnight.setHours(0, 0, 0, 0);
  var today = midnight.getTime();
  var groups = { pinned: [], today: [], yesterday: [], earlier: [], dormant: [] };
  sessions.forEach(function(s) {
    var stamp = Date.parse(s.updated || '');
    if (s.pinned) groups.pinned.push(s);
    else if (isNaN(stamp)) groups.earlier.push(s);
    else if (nowMs - stamp >= SESSION_DORMANT_DAYS * SESSION_DAY_MS) groups.dormant.push(s);
    else if (stamp >= today) groups.today.push(s);
    else if (stamp >= today - SESSION_DAY_MS) groups.yesterday.push(s);
    else groups.earlier.push(s);
  });
  return groups;
}
window._groupSessions = groupSessions;

function sessionListNote(text, extraClass) {
  var note = document.createElement('p');
  note.className = 'sidebar-view-empty' + (extraClass ? ' ' + extraClass : '');
  note.textContent = text;
  return note;
}

function sessionGroupHead(label, count, glyph) {
  var head = document.createElement('div');
  head.className = 'session-group-head';
  head.innerHTML = (glyph ? SidebarNav.icon(glyph, 'sidebar-icon-sm') : '') +
    '<span class="session-group-label">' + label + '</span>' +
    '<span class="session-group-count">' + SidebarNav.pad(count) + '</span>';
  return head;
}

function sessionRow(s) {
  var el = document.createElement('div');
  el.className = 'session-item' + (s.pinned ? ' is-pinned' : '');
  el.setAttribute('data-session-id', s.id);
  var chipHtml = renderChip('outlined-muted', HvUtils.escapeHtml(s.msgs), 'session-item-chip');
  var lockHtml = s.locked ? ' ' + renderChip('outlined-muted', 'IN USE', 'session-lock') : '';
  el.innerHTML =
    '<span class="session-item-title">' + HvUtils.escapeHtml(s.title) + '</span>' +
    '<div class="session-item-meta">' +
      (s.pinned ? PIN_GLYPH : '') + chipHtml + lockHtml +
      '<span class="session-item-age">' + HvUtils.escapeHtml(s.age) + '</span>' +
    '</div>' +
    '<button class="session-delete-btn" data-tooltip="Delete" aria-label="Delete">&times;</button>';
  el.querySelector('.session-item-title').onclick = function() {
    if (s.locked) return;
    sessionRecap.hide();
    openInNewTab(s.id, s.title);
  };
  el.querySelector('.session-delete-btn').onclick = function(e) { e.stopPropagation(); deleteSession(s.id, el); };
  el.addEventListener('contextmenu', function(e) {
    e.preventDefault();
    e.stopPropagation();
    sessionRecap.hide();
    ctxMenu.show(e.clientX, e.clientY, s.id, el, s.pinned);
  });
  el.addEventListener('mouseenter', function() { sessionRecap.schedule(el, s); });
  el.addEventListener('mouseleave', function() { sessionRecap.scheduleHide(); });
  return el;
}

function renderSessionGroups(sessions) {
  var groups = groupSessions(sessions, Date.now());
  [['pinned', 'Pinned', 'pin'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['earlier', 'Earlier']].forEach(function(spec) {
    var list = groups[spec[0]];
    if (!list.length) return;
    sessionList.appendChild(sessionGroupHead(spec[1], list.length, spec[2]));
    list.forEach(function(s) { sessionList.appendChild(sessionRow(s)); });
  });
  if (!groups.dormant.length) return;
  var fold = document.createElement('button');
  fold.type = 'button';
  fold.className = 'session-dormant-fold';
  fold.setAttribute('aria-expanded', sessionDormantOpen ? 'true' : 'false');
  fold.setAttribute('data-testid', 'session-dormant-fold');
  fold.innerHTML = SidebarNav.icon('chevron', 'sidebar-icon-sm session-dormant-chevron') + SidebarNav.icon('moon', 'sidebar-icon-sm') +
    '<span class="session-group-label">Dormant</span><span class="session-group-count">' + SidebarNav.pad(groups.dormant.length) + '</span>';
  var dormantList = document.createElement('div');
  dormantList.className = 'session-dormant-list';
  dormantList.hidden = !sessionDormantOpen;
  groups.dormant.forEach(function(s) { dormantList.appendChild(sessionRow(s)); });
  fold.addEventListener('click', function() {
    sessionDormantOpen = !sessionDormantOpen;
    fold.setAttribute('aria-expanded', sessionDormantOpen ? 'true' : 'false');
    dormantList.hidden = !sessionDormantOpen;
  });
  sessionList.appendChild(fold);
  sessionList.appendChild(dormantList);
}

function refreshSessions() {
  var btn = document.getElementById('session-refresh-btn');
  if (btn) {
    btn.classList.remove('spinning');
    // Restart the animation even if triggered twice quickly
    void btn.offsetWidth;
    btn.classList.add('spinning');
  }
  pywebview.api.list_sessions().then(function(data) {
    sessionList.innerHTML = '';
    if (data && data.auth_required) {
      sessionList.appendChild(sessionListNote(data.auth_hint || 'Not logged in - run kiro-cli login', 'sidebar-view-warning'));
    } else if (!data || !data.sessions.length) {
      sessionList.appendChild(sessionListNote('No saved sessions'));
    } else {
      // Sessions open in a tab already show under Open Tabs.
      var openIds = window._getOpenSessionIds ? window._getOpenSessionIds() : {};
      var closed = data.sessions.filter(function(s) { return !openIds[s.id]; });
      if (closed.length) renderSessionGroups(closed);
      else sessionList.appendChild(sessionListNote('All sessions open as tabs'));
    }
    if (window.SidebarNav) SidebarNav.refreshCount();
  });
}

// Saves a session as a shared session file through a save dialog.
function shareSession(sessionId) {
  var a = window.pywebview && pywebview.api;
  if (!a || !a.export_session) return;
  a.export_session(sessionId).then(function(res) {
    if (!res || res.cancelled || !window.HvToast) return;
    if (res.ok) HvToast.show({ variant: 'success', message: 'shared session saved: ' + res.path });
    else HvToast.show({ variant: 'error', message: 'share failed: ' + (res.error || 'unknown error') });
  });
}

// Hover recap for a saved session: first prompt, last reply, span, and what it touched.
var sessionRecap = (function() {
  var card = document.createElement('div');
  card.className = 'session-recap';
  card.setAttribute('role', 'tooltip');
  card.setAttribute('data-testid', 'session-recap');
  document.body.appendChild(card);
  var cache = {};
  var showTimer = null, hideTimer = null, shownFor = null;
  var FILES_SHOWN = 2;
  var SKILLS_SHOWN = 4;

  function esc(text) { return HvUtils.escapeHtml(String(text == null ? '' : text)); }

  // File name without its folders; the full path stays in the item's title.
  function baseName(path) {
    var parts = String(path || '').split(/[\\/]/);
    return parts[parts.length - 1] || String(path || '');
  }

  function span(started, ended) {
    var mins = Math.round((Date.parse(ended) - Date.parse(started)) / 60000);
    if (isNaN(mins) || mins < 0) return '';
    return mins >= 60 ? Math.floor(mins / 60) + 'h ' + SidebarNav.pad(mins % 60) + 'm' : mins + 'm';
  }

  // One foot line: the first `limit` items, then "+N more". Paths show as file names.
  function footLine(glyph, label, items, limit, opts) {
    if (!items || !items.length) return '';
    opts = opts || {};
    var shown = items.slice(0, limit);
    var html = shown.map(function(item) {
      var text = opts.paths ? baseName(item) : item;
      return '<span class="' + (opts.itemClass || 'session-recap-item') + '"' +
        (opts.paths ? ' title="' + esc(item) + '"' : '') + '>' + esc(text) + '</span>';
    }).join('');
    if (items.length > limit) html += '<span class="session-recap-more">+' + (items.length - limit) + ' more</span>';
    return '<div class="session-recap-line' + (opts.paths ? ' session-recap-files' : '') + '" data-tooltip="' + label + '" aria-label="' + label + '">' +
      SidebarNav.icon(glyph, 'sidebar-icon-sm') + '<div class="session-recap-items">' + html + '</div></div>';
  }

  function render(s, recap) {
    var facts = '<span class="session-recap-fact">' + SidebarNav.icon('message', 'sidebar-icon-sm') + SidebarNav.pad(recap.turns) + ' turns</span>';
    var duration = span(recap.started, recap.ended);
    if (duration) facts += '<span class="session-recap-fact">' + SidebarNav.icon('clock', 'sidebar-icon-sm') + duration + '</span>';
    if (s.age) facts += '<span class="session-recap-fact">' + esc(s.age) + '</span>';
    var files = recap.files || [];
    var created = files.filter(function(f) { return f.action === 'write'; }).map(function(f) { return f.path; });
    var edited = files.filter(function(f) { return f.action !== 'write'; }).map(function(f) { return f.path; });
    var foot = footLine('branch', 'Branch', recap.branch ? [recap.branch] : [], 1, { itemClass: 'session-recap-branch' }) +
      footLine('box', 'Skills loaded', recap.skills, SKILLS_SHOWN) +
      footLine('workflows', 'Workflows run', recap.workflows, FILES_SHOWN) +
      footLine('filePlus', 'Files created', created, FILES_SHOWN, { paths: true }) +
      footLine('filePen', 'Files edited', edited, FILES_SHOWN, { paths: true });
    card.innerHTML =
      '<div class="session-recap-title">' + esc(s.title) + '</div>' +
      '<div class="session-recap-facts">' + facts + '</div>' +
      (recap.firstPrompt ? '<div class="session-recap-block"><span class="session-recap-label">First prompt</span>' +
        '<p class="session-recap-text">' + esc(recap.firstPrompt) + '</p></div>' : '') +
      (recap.lastReply ? '<div class="session-recap-block"><span class="session-recap-label">Last reply</span>' +
        '<p class="session-recap-text">' + esc(recap.lastReply) + '</p></div>' : '') +
      (foot ? '<div class="session-recap-foot">' + foot + '</div>' : '');
  }

  function place(row) {
    var r = row.getBoundingClientRect();
    card.style.left = Math.min(r.right + 8, window.innerWidth - card.offsetWidth - 8) + 'px';
    card.style.top = Math.max(8, Math.min(r.top, window.innerHeight - card.offsetHeight - 8)) + 'px';
  }

  function open(row, s) {
    var key = s.id + '|' + (s.updated || '');
    function draw(recap) {
      if (!recap || !row.isConnected) return;
      cache[key] = recap;
      render(s, recap);
      card.setAttribute('data-open', 'true');
      shownFor = s.id;
      place(row);
    }
    if (cache[key]) return draw(cache[key]);
    var a = window.pywebview && pywebview.api;
    if (!a || !a.get_session_recap) return;
    a.get_session_recap(s.id).then(function(recap) {
      // Only draw when the pointer is still on this row.
      if (row.matches(':hover')) draw(recap);
    });
  }

  function schedule(row, s) {
    clearTimeout(hideTimer);
    clearTimeout(showTimer);
    var delay = card.getAttribute('data-open') === 'true' ? 80 : 400;
    showTimer = setTimeout(function() { open(row, s); }, delay);
  }

  function scheduleHide() {
    clearTimeout(showTimer);
    hideTimer = setTimeout(hide, 150);
  }

  function hide() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    card.setAttribute('data-open', 'false');
    shownFor = null;
  }

  card.addEventListener('mouseenter', function() { clearTimeout(hideTimer); });
  card.addEventListener('mouseleave', scheduleHide);
  return { schedule: schedule, scheduleHide: scheduleHide, hide: hide, shown: function() { return shownFor; } };
})();

// Backend reaped a scratch session created to satisfy the session-load protocol.
// The list is only rebuilt on request, so re-query rather than leave a stale entry.
window.__acpSessionsChanged = function(data) {
  if (typeof refreshSessions !== 'function') return;
  if (!sidebar || !sidebar.classList.contains('open')) return;
  refreshSessions();
};

function loadSession(id) {
  // Hold back stream updates and sends until the load settles. The loading
  // block is the tab's content until the history push replaces it or a load
  // failure replaces it with Retry; the backend sends one or the other for
  // every load, and both clear the hold.
  _loadingHistory = true;
  showTabLoading(msgs, 'Loading session');
  pywebview.api.load_session(id);
}

function openInNewTab(sessionId, title) {
  if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.open_session_in_tab) return;
  pywebview.api.open_session_in_tab(sessionId).then(function(tabId) {
    if (!tabId) return; // error pushed from backend
    _addTabToUI(tabId, title || 'New Chat', sessionId);
    switchTab(tabId);
    // Unless history already arrived, the new tab shows its loading block.
    var box = tabs[tabId] && tabs[tabId].msgsEl;
    if (box && tabHasNoContent(box)) showTabLoading(box, 'Loading session');
    // Refresh session list to remove the now-open session
    refreshSessions();
  });
}

function deleteSession(id, el) {
  var title = el ? (el.querySelector('.session-item-title') || {}).textContent : null;
  pywebview.api.delete_session(id).then(function() {
    if (el) {
      el.classList.add('session-removing');
      setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 200);
    }
    if (window.HvToast) {
      window.HvToast.show({
        variant: 'success',
        message: 'session deleted' + (title ? ': ' + title : '')
      });
    }
  }).catch(function() {
    if (window.HvToast) window.HvToast.show({ variant: 'error', message: 'session delete failed' });
  });
}

// Keyboard shortcuts
document.addEventListener('keydown', function(e) {
  // Ctrl+Shift+B: debug - cycle the error bar through its states then hide.
  // Ctrl+Shift+B is a debug chord, unrelated to the sidebar toggle.
  if (e.ctrlKey && e.shiftKey && (e.key === 'B' || e.key === 'b')) {
    e.preventDefault();
    if (!window.HaErrorBar) return;
    var steps = [
      function () { HaErrorBar.setMessage('Connection lost.', 'error'); HaErrorBar.setAction('Reconnect', function () { HaErrorBar.hide(); }); },
      function () { HaErrorBar.clearAction(); HaErrorBar.setMessage('Watcher reconnecting...', 'warning'); },
      function () { HaErrorBar.setMessage('Rebuilding...', 'info'); },
      function () { HaErrorBar.setMessage('Reconnected automatically', 'success'); },
      function () { HaErrorBar.hide(); }
    ];
    window.__errorBarDebugStep = (window.__errorBarDebugStep || 0) % steps.length;
    steps[window.__errorBarDebugStep]();
    window.__errorBarDebugStep++;
    return;
  }
  // Ctrl+\: toggle sidebar
  if (e.ctrlKey && e.key === '\\') { e.preventDefault(); toggleSidebar(); }
  // Ctrl+N: new tab (was in-place newSession; tabs are the primary UX now)
  if (e.ctrlKey && e.key === 'n') { e.preventDefault(); if (typeof createTab === 'function') createTab(); else newSession(); }
  // f: toggle fullscreen (when not typing, and no modifier - avoid clashing with Ctrl+F search).
  // Suppress whenever focus is in any text-entry context (prompt textarea, tab-rename input,
  // or any contenteditable) so a literal lowercase 'f' can be typed into titles and fields.
  if (e.key === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    var ae = document.activeElement;
    var typing = ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable);
    if (!typing) { e.preventDefault(); pywebview.api.toggle_fullscreen(); }
  }
});

// Expose for inline onclick in shell.html
window.toggleSidebar = toggleSidebar;
