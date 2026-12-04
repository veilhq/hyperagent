/* ===== Hyperagent: Sidebar Agents view ===== */
// Live roster of every agent working in an open tab (tab agent, subagents, workflows) plus custom agent definitions.

var sidebarAgents = (function() {
  var host = document.getElementById('sidebar-view-agents');
  var subagents = {}; // tabId -> { toolCallId: {type, description, status, tools} }
  var definitions = null;
  var subTab = 'live';
  var SUBAGENT_TOOLS = { Agent: true, Task: true };
  var KEEP_FINISHED = 6;

  function nav() { return window.SidebarNav; }
  function esc(text) { return HvUtils.escapeHtml(String(text == null ? '' : text)); }
  function tabKey(update) { return (update && update._tabId) || (typeof activeTabId !== 'undefined' ? activeTabId : null) || 'tab'; }

  // Records subagent launches, their status, and how many tool calls each one made.
  function track(update) {
    if (!update || (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')) return false;
    var key = tabKey(update);
    var list = subagents[key] || (subagents[key] = {});
    var parent = parentToolUseId(update);
    if (parent && list[parent]) {
      if (update.sessionUpdate === 'tool_call') list[parent].tools++;
      return true;
    }
    var entry = list[update.toolCallId];
    if (!entry && !SUBAGENT_TOOLS[claudeToolName(update)]) return false;
    if (!entry) entry = list[update.toolCallId] = { type: '', description: '', status: 'in_progress', tools: 0, order: Date.now() };
    var input = update.rawInput || {};
    if (input.subagent_type) entry.type = input.subagent_type;
    if (input.description) entry.description = input.description;
    if (update.status) entry.status = update.status;
    prune(list);
    return true;
  }

  // Keeps every running subagent and only the newest few finished ones per tab.
  function prune(list) {
    var finished = Object.keys(list).filter(function(id) { return !isRunning(list[id]); })
      .sort(function(a, b) { return list[b].order - list[a].order; });
    finished.slice(KEEP_FINISHED).forEach(function(id) { delete list[id]; });
  }

  function isRunning(entry) { return entry.status === 'pending' || entry.status === 'in_progress'; }

  // A finished turn ends any subagent the adapter never closed.
  function settle(tabId) {
    var list = subagents[tabId || tabKey(null)];
    if (!list) return;
    Object.keys(list).forEach(function(id) { if (isRunning(list[id])) list[id].status = 'completed'; });
  }

  function tabState(tab) {
    var cls = tab.el.classList;
    if (cls.contains('crashed') || cls.contains('errored')) return 'failed';
    if (cls.contains('needs-input')) return 'needs-you';
    if (cls.contains('prompting') || tab.state === 'prompting') return 'running';
    if (cls.contains('done')) return 'done';
    return 'idle';
  }

  var STATE_GLYPH = {
    running: ['loader', 'live', 'Running'], 'needs-you': ['alert', 'warning', 'Needs you'],
    failed: ['x', 'error', 'Failed'], done: ['check', 'success', 'Done'], idle: ['pause', '', 'Idle'],
    blocked: ['ban', 'warning', 'Blocked']
  };

  function stateMark(state) {
    var g = STATE_GLYPH[state] || STATE_GLYPH.idle;
    return '<span class="sidebar-agent-state" data-state="' + state + '" data-tone="' + g[1] + '" role="img" aria-label="' + g[2] +
      '" data-tooltip="' + g[2] + '">' + nav().icon(g[0], 'sidebar-icon-sm') + '</span>';
  }

  function chip(text, tone) {
    return '<span class="status-chip status-chip-outlined-muted sidebar-agent-chip"' + (tone ? ' data-tone="' + tone + '"' : '') + '>' + text + '</span>';
  }

  function tokensText(n) { return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n || 0); }

  function tabTokens(tabId) {
    if (tabId === activeTabId && typeof sessionTokensIn !== 'undefined') return (sessionTokensIn || 0) + (sessionTokensOut || 0);
    var rs = tabs[tabId] && tabs[tabId].renderState;
    return rs ? (rs.sessionTokensIn || 0) + (rs.sessionTokensOut || 0) : 0;
  }

  function stopButton(label, action) {
    return '<button type="button" class="sidebar-row-action sidebar-row-action-danger" data-stop="' + action + '" aria-label="' + label +
      '" data-tooltip="' + label + '">' + nav().icon('stop', 'sidebar-icon-sm') + '</button>';
  }

  function row(state, title, meta, action) {
    return '<div class="sidebar-agent-row"><div class="sidebar-agent-line">' + stateMark(state) +
      '<span class="sidebar-agent-title">' + esc(title) + '</span>' + (action || '') + '</div>' +
      '<div class="sidebar-agent-meta">' + meta + '</div></div>';
  }

  function workflowsFor(tabId) {
    if (typeof workflowCards === 'undefined') return [];
    return Object.keys(workflowCards).filter(function(id) {
      var entry = workflowCards[id];
      return entry.data && (entry.tabId || activeTabId) === tabId;
    }).map(function(id) { return workflowCards[id]; });
  }

  // Rows for one open tab: its own agent, then subagents, then workflows.
  function tabRows(tabId) {
    var tab = tabs[tabId];
    var state = tabState(tab);
    var tokens = tabTokens(tabId);
    var html = row(state, 'Tab agent', chip('tab') + (tokens ? '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num">' +
      tokensText(tokens) + '</span>' : ''), state === 'running' ? stopButton('Stop this turn', 'tab:' + tabId) : '');
    var list = subagents[tabId] || {};
    Object.keys(list).sort(function(a, b) { return list[a].order - list[b].order; }).forEach(function(id) {
      var s = list[id];
      var sState = isRunning(s) ? 'running' : s.status === 'failed' ? 'failed' : 'done';
      html += row(sState, s.description || s.type || 'Subagent', chip('subagent') + (s.type ? chip(esc(s.type)) : '') +
        '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num">' + nav().pad(s.tools) + ' tools</span>');
    });
    workflowsFor(tabId).forEach(function(entry) {
      var data = entry.data;
      var tally = typeof workflowAgentCounts === 'function' ? workflowAgentCounts(data) : { running: 0, blocked: 0, count: 0, done: 0 };
      var active = typeof workflowIsActive === 'function' && workflowIsActive(data.state);
      var wState = tally.blocked && active ? 'blocked' : active ? 'running' : data.state === 'failed' ? 'failed' : 'done';
      var meta = chip('workflow') + chip(nav().pad(tally.done) + '/' + nav().pad(tally.count) + ' agents') +
        (tally.blocked ? chip(nav().pad(tally.blocked) + ' blocked', 'warning') : '') +
        '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num">' + tokensText(data.tokens || 0) + '</span>';
      var stop = active && data.canStop && !data.stopping ? stopButton('Stop workflow', 'wf:' + data.id + ':' + (entry.tabId || '')) : '';
      html += row(wState, data.name || 'workflow', meta, stop);
    });
    return html;
  }

  function runningCount() {
    if (typeof tabs === 'undefined') return 0;
    var n = 0;
    Object.keys(tabs).forEach(function(tabId) {
      if (tabState(tabs[tabId]) === 'running') n++;
      var list = subagents[tabId] || {};
      Object.keys(list).forEach(function(id) { if (isRunning(list[id])) n++; });
      workflowsFor(tabId).forEach(function(entry) {
        if (typeof workflowIsActive === 'function' && workflowIsActive(entry.data.state)) n++;
      });
    });
    return n;
  }

  function subTabs() {
    return '<div class="sidebar-subtabs" role="tablist" aria-label="Agents">' + [['live', 'Live'], ['defined', 'Defined']].map(function(t) {
      return '<button type="button" class="sidebar-subtab" role="tab" data-sub="' + t[0] + '" aria-selected="' + (subTab === t[0]) + '">' + t[1] + '</button>';
    }).join('') + '</div>';
  }

  function renderLive() {
    var ids = typeof tabs === 'undefined' ? [] : Object.keys(tabs);
    if (!ids.length) return '<p class="sidebar-view-empty">No open tabs.</p>';
    return ids.map(function(tabId) {
      var tab = tabs[tabId];
      return '<div class="session-group-head"><span class="session-group-label sidebar-agent-tab">' + esc(tab.title || 'New Chat') + '</span></div>' +
        '<div class="sidebar-agent-list">' + tabRows(tabId) + '</div>';
    }).join('');
  }

  function renderDefined() {
    if (definitions === null) return '<p class="sidebar-view-empty">Loading agent definitions...</p>';
    if (!definitions.length) {
      return '<p class="sidebar-view-empty">No custom agents. Add one under .claude/agents or .kiro/agents in the workspace or your home folder.</p>';
    }
    return '<div class="sidebar-agent-list">' + definitions.map(function(d) {
      var meta = chip(esc(d.scope)) + chip(esc(d.backend === 'kiro' ? 'kiro' : 'claude')) + chip(esc(d.model)) +
        '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num">' + nav().pad((d.tools || []).length) + ' tools</span>';
      return '<div class="sidebar-agent-row" data-tooltip="' + esc(d.path) + '"><div class="sidebar-agent-line">' +
        '<span class="sidebar-agent-state">' + nav().icon('user', 'sidebar-icon-sm') + '</span>' +
        '<span class="sidebar-agent-title">' + esc(d.name) + '</span></div>' +
        (d.description ? '<p class="sidebar-agent-desc">' + esc(d.description) + '</p>' : '') +
        '<div class="sidebar-agent-meta">' + meta + '</div></div>';
    }).join('') + '</div>';
  }

  function render() {
    if (!host || !nav()) return;
    host.innerHTML = subTabs() + (subTab === 'live' ? renderLive() : renderDefined());
    host.querySelectorAll('[data-sub]').forEach(function(btn) {
      btn.addEventListener('click', function() { subTab = btn.getAttribute('data-sub'); refresh(); });
    });
    host.querySelectorAll('[data-stop]').forEach(function(btn) {
      btn.addEventListener('click', function() { stop(btn.getAttribute('data-stop')); });
    });
  }

  function stop(action) {
    var a = window.pywebview && pywebview.api;
    if (!a) return;
    var parts = action.split(':');
    if (parts[0] === 'tab') a.cancel(null, parts[1]);
    else if (parts[0] === 'wf') a.stop_workflow(parts[1], parts[2] || null);
  }

  function refresh() {
    if (subTab === 'defined' && window.pywebview && pywebview.api && pywebview.api.list_agent_definitions) {
      pywebview.api.list_agent_definitions().then(function(found) {
        definitions = found || [];
        if (subTab === 'defined') render();
      });
    }
    render();
  }

  var redrawTimer = null;
  // Redraws at most a few times a second while the view is on screen.
  function redrawSoon() {
    if (!nav() || nav().current() !== 'agents') return;
    if (redrawTimer) return;
    redrawTimer = setTimeout(function() {
      redrawTimer = null;
      if (subTab === 'live' && nav().isOpen()) render();
      nav().refreshCount();
    }, 250);
  }

  var prevUpdate = window.__acpUpdate;
  window.__acpUpdate = function(update) {
    if (prevUpdate) prevUpdate(update);
    if (track(update)) redrawSoon();
  };
  var prevTurnEnd = window.__acpTurnEnd;
  window.__acpTurnEnd = function(data) {
    if (prevTurnEnd) prevTurnEnd(data);
    settle(data && data._tabId);
    redrawSoon();
  };
  var prevStateChange = window.__acpStateChange;
  window.__acpStateChange = function(data) {
    if (prevStateChange) prevStateChange(data);
    redrawSoon();
  };

  if (nav()) nav().register('agents', { refresh: refresh, count: runningCount });
  return { track: track, settle: settle, runningCount: runningCount, refresh: refresh, redraw: redrawSoon };
})();
