/* ===== Hyperagent: Sidebar view rail ===== */
// Icon rail that switches the sidebar panel between Sessions, Agents, Bots, Workflows and Artifacts.

window.SidebarNav = (function() {
  // Lucide glyph paths, drawn at stroke 2 with round caps and joins.
  var ICONS = {
    sessions: '<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/>',
    agents: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    workflows: '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>',
    artifacts: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.73V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/><path d="m7.5 4.27 9 5.15"/>',
    pin: '<line x1="12" x2="12" y1="17" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    pause: '<circle cx="12" cy="12" r="10"/><line x1="10" x2="10" y1="15" y2="9"/><line x1="14" x2="14" y1="15" y2="9"/>',
    alert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    x: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
    stop: '<circle cx="12" cy="12" r="10"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    filePen: '<path d="M12.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v9.5"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M13.378 15.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/>',
    filePlus: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 18v-6"/>',
    branch: '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h3"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    play: '<circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>'
  };
  ICONS.bots = ICONS.bot;

  var LABELS ={ sessions: 'Sessions', agents: 'Agents', bots: 'Bots', workflows: 'Workflows', artifacts: 'Artifacts' };
  var ORDER = ['sessions', 'agents', 'bots', 'workflows', 'artifacts'];
  var views = {};
  var current = 'sessions';
  var rail = document.getElementById('sidebar-rail');
  var nameEl = document.getElementById('sidebar-panel-name');
  var countEl = document.getElementById('sidebar-panel-count');

  // Inline Lucide SVG markup for a glyph name; extraClass sizes it (sidebar-icon-sm).
  function icon(name, extraClass) {
    return '<svg class="sidebar-icon' + (extraClass ? ' ' + extraClass : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
      ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  function pad(n) { n = Math.max(0, n | 0); return n < 10 ? '0' + n : String(n); }

  function isOpen() { return typeof sidebar !== 'undefined' && sidebar && sidebar.classList.contains('open'); }

  function buttons() { return rail ? Array.prototype.slice.call(rail.querySelectorAll('.sidebar-rail-tab')) : []; }

  function renderRail() {
    if (!rail) return;
    rail.innerHTML = ORDER.map(function(id) {
      return '<button type="button" class="sidebar-rail-tab" role="tab" id="sidebar-rail-' + id + '" data-view="' + id + '"' +
        ' aria-controls="sidebar-view-' + id + '" aria-label="' + LABELS[id] + '" data-tooltip="' + LABELS[id] + '"' +
        ' data-testid="sidebar-rail-' + id + '">' + icon(id) + '</button>';
    }).join('');
    buttons().forEach(function(btn, index) {
      btn.addEventListener('click', function() { show(btn.getAttribute('data-view')); });
      btn.addEventListener('keydown', function(e) {
        var step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        var all = buttons();
        var next = all[(index + step + all.length) % all.length];
        show(next.getAttribute('data-view'));
        next.focus();
      });
    });
  }

  // Registers a view's refresh(), count() and optional onShow() hooks.
  function register(id, hooks) { views[id] = hooks || {}; }

  // Switches the panel to a view; persist=false skips saving it to preferences.
  function show(id, persist) {
    if (!LABELS[id]) return;
    current = id;
    buttons().forEach(function(btn) {
      var on = btn.getAttribute('data-view') === id;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll('.sidebar-view').forEach(function(panel) {
      panel.hidden = panel.getAttribute('data-view') !== id;
    });
    if (nameEl) nameEl.textContent = LABELS[id];
    if (isOpen()) refresh();
    else refreshCount();
    if (persist !== false && window.pywebview && pywebview.api && pywebview.api.set_sidebar_view) {
      pywebview.api.set_sidebar_view(id);
    }
  }

  // Reloads the current view's data, then its count.
  function refresh() {
    var hooks = views[current] || {};
    if (hooks.refresh) hooks.refresh();
    refreshCount();
  }

  // Redraws the two-digit count in the panel head for the current view.
  function refreshCount() {
    var hooks = views[current] || {};
    var count = hooks.count ? hooks.count() : null;
    if (countEl) countEl.textContent = typeof count === 'number' ? pad(count) : '';
  }

  renderRail();
  show('sessions', false);

  register('sessions', {
    refresh: function() { if (typeof refreshSessions === 'function') refreshSessions(); },
    count: function() { return document.querySelectorAll('#session-list .session-item').length; }
  });
  register('workflows', {
    count: function() {
      var n = typeof visibleWorkflowCardCount === 'function' ? visibleWorkflowCardCount() : 0;
      var empty = document.querySelector('.sidebar-workflows-empty');
      if (empty) empty.hidden = n > 0;
      return n;
    }
  });

  window.addEventListener('pywebviewready', function() {
    if (!pywebview.api.get_sidebar_view) return;
    pywebview.api.get_sidebar_view().then(function(view) {
      if (view && view !== current) show(view, false);
    });
  });

  return {
    icon: icon, pad: pad, register: register, show: show, refresh: refresh, refreshCount: refreshCount,
    current: function() { return current; }, isOpen: isOpen
  };
})();
