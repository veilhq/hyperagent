/* ===== Hyperagent: Sidebar Artifacts view ===== */
// Shared sessions a teammate sent, files recent sessions produced, and the route to Claude artifacts.

var sidebarArtifacts = (function() {
  var host = document.getElementById('sidebar-view-artifacts');
  var subTab = 'shared';
  var shared = null, outputs = null, claude = null;

  function nav() { return window.SidebarNav; }
  function api() { return window.pywebview && pywebview.api; }
  function esc(text) { return HvUtils.escapeHtml(String(text == null ? '' : text)); }

  function ageOf(iso) {
    var ms = Date.now() - Date.parse(iso || '');
    if (isNaN(ms)) return '';
    var hours = ms / 3600000;
    if (hours < 1) return Math.max(1, Math.round(hours * 60)) + 'm';
    if (hours < 24) return Math.round(hours) + 'h';
    return Math.round(hours / 24) + 'd';
  }

  function chip(inner, tone) {
    return '<span class="status-chip status-chip-outlined-muted sidebar-agent-chip"' + (tone ? ' data-tone="' + tone + '"' : '') + '>' + inner + '</span>';
  }

  function subTabs() {
    return '<div class="sidebar-subtabs" role="tablist" aria-label="Artifacts">' +
      [['shared', 'Shared'], ['outputs', 'Outputs'], ['claude', 'Claude']].map(function(t) {
        return '<button type="button" class="sidebar-subtab" role="tab" data-sub="' + t[0] + '" aria-selected="' + (subTab === t[0]) + '"' +
          ' data-testid="sidebar-artifacts-' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</div>';
  }

  function note(text, tone, glyph) {
    return '<div class="sidebar-note"' + (tone ? ' data-tone="' + tone + '"' : '') + '><span class="sidebar-note-icon">' +
      nav().icon(glyph || 'info', 'sidebar-icon-sm') + '</span><p class="sidebar-note-text">' + esc(text) + '</p></div>';
  }

  function renderShared() {
    var html = '<div class="sidebar-view-actions"><button type="button" class="action-button action-button-ghost sidebar-view-action" data-act="import"' +
      ' data-testid="sidebar-import-shared">' + nav().icon('download', 'sidebar-icon-sm') + 'Import</button></div>';
    if (shared === null) return html + '<p class="sidebar-view-empty">Loading...</p>';
    if (!shared.length) {
      return html + '<p class="sidebar-view-empty">No shared sessions yet. Import a .hyperagent-session.json a teammate sent; share your own from a session\'s right-click menu.</p>';
    }
    return html + '<div class="sidebar-agent-list">' + shared.map(function(s) {
      return '<div class="sidebar-agent-row sidebar-artifact-row" data-open="' + esc(s.sessionId) + '" data-title="' + esc(s.title) + '">' +
        '<div class="sidebar-agent-line"><span class="sidebar-agent-state">' + nav().icon('message', 'sidebar-icon-sm') + '</span>' +
        '<span class="sidebar-agent-title">' + esc(s.title) + '</span></div>' +
        '<div class="sidebar-agent-meta">' + chip(nav().icon('user', 'sidebar-icon-sm') + esc(s.sender)) +
        '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num">' + ageOf(s.imported) + '</span></div></div>';
    }).join('') + '</div>';
  }

  function renderOutputs() {
    if (outputs === null) return '<p class="sidebar-view-empty">Reading recent sessions...</p>';
    if (!outputs.length) return '<p class="sidebar-view-empty">No recent session wrote or edited a file.</p>';
    return outputs.map(function(s) {
      return '<div class="session-group-head"><span class="session-group-label sidebar-artifact-session" data-tooltip="' + esc(s.title) + '">' +
        esc(s.title) + '</span><span class="session-group-count">' + nav().pad(s.files.length) + '</span></div>' +
        '<div class="sidebar-artifact-files">' + s.files.map(function(f) {
          var created = f.action === 'write';
          return '<div class="sidebar-artifact-file" data-tooltip="' + (created ? 'Created' : 'Edited') + '">' +
            nav().icon(created ? 'filePlus' : 'filePen', 'sidebar-icon-sm') + '<span class="sidebar-artifact-path">' + esc(f.path) + '</span></div>';
        }).join('') + '</div>';
    }).join('');
  }

  function renderClaude() {
    if (claude === null) return '<p class="sidebar-view-empty">Checking the Claude Code connection...</p>';
    var html = note(claude.reason || '', claude.available ? 'info' : 'warning', claude.available ? 'info' : 'alert');
    html += '<div class="sidebar-view-actions"><button type="button" class="action-button action-button-ghost sidebar-view-action" data-act="gallery"' +
      ' data-testid="sidebar-claude-gallery">' + nav().icon('external', 'sidebar-icon-sm') + 'Open gallery</button>';
    if (claude.commandAdvertised) {
      html += '<button type="button" class="action-button action-button-ghost sidebar-view-action" data-act="run-artifacts">' +
        nav().icon('terminal', 'sidebar-icon-sm') + 'Run /artifacts</button>';
    }
    return html + '</div>';
  }

  function render() {
    if (!host || !nav()) return;
    var body = subTab === 'shared' ? renderShared() : subTab === 'outputs' ? renderOutputs() : renderClaude();
    host.innerHTML = subTabs() + body;
    host.querySelectorAll('[data-sub]').forEach(function(btn) {
      btn.addEventListener('click', function() { subTab = btn.getAttribute('data-sub'); refresh(); });
    });
    host.querySelectorAll('[data-act]').forEach(function(btn) {
      btn.addEventListener('click', function() { act(btn.getAttribute('data-act')); });
    });
    host.querySelectorAll('[data-open]').forEach(function(rowEl) {
      rowEl.addEventListener('click', function() {
        if (typeof openInNewTab === 'function') openInNewTab(rowEl.getAttribute('data-open'), rowEl.getAttribute('data-title'));
      });
    });
  }

  function act(action) {
    var a = api();
    if (!a) return;
    if (action === 'import') {
      a.import_shared_session().then(function(res) {
        if (!res || res.cancelled) return;
        if (!res.ok) {
          if (window.HvToast) HvToast.show({ variant: 'error', message: res.error || 'import failed' });
          return;
        }
        if (window.HvToast) HvToast.show({ variant: 'success', message: 'imported from ' + res.sender + ': ' + res.title });
        if (typeof openInNewTab === 'function') openInNewTab(res.sessionId, res.title);
        refresh();
      });
    } else if (action === 'gallery' && claude) {
      a.open_external(claude.galleryUrl);
    } else if (action === 'run-artifacts' && typeof send === 'function' && typeof input !== 'undefined') {
      input.value = '/artifacts';
      send();
    }
  }

  function count() {
    if (subTab === 'shared') return shared ? shared.length : 0;
    if (subTab === 'outputs') return outputs ? outputs.length : 0;
    return null;
  }

  function refresh() {
    var a = api();
    render();
    if (!a) return;
    var loader = subTab === 'shared' ? a.list_shared_sessions : subTab === 'outputs' ? a.list_session_outputs : a.list_claude_artifacts;
    if (!loader) return;
    var asked = subTab;
    loader().then(function(result) {
      if (asked === 'shared') shared = result || [];
      else if (asked === 'outputs') outputs = result || [];
      else claude = result || { reason: '', galleryUrl: '' };
      if (subTab === asked) render();
      if (nav()) nav().refreshCount();
    });
  }

  if (nav()) nav().register('artifacts', { refresh: refresh, count: count });
  return { refresh: refresh };
})();
