/* ===== Hyperagent: Sidebar Agents view ===== */
// Live roster of every agent working in an open tab (tab agent, subagents, workflows) plus custom agent definitions.

var sidebarAgents = (function() {
  var host = document.getElementById('sidebar-view-agents');
  var subagents = {}; // tabId -> { toolCallId: {type, description, status, tools} }
  var definitions = null;
  var expanded = {}; // definition path -> true while its card shows the full description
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
    // A subagent a finished turn settled stays done; a late update can only mark it failed.
    if (update.status && (!entry.settled || update.status === 'failed')) entry.status = update.status;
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
    Object.keys(list).forEach(function(id) {
      if (isRunning(list[id])) list[id].status = 'completed';
      list[id].settled = true;
    });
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
    blocked: ['ban', 'warning', 'Blocked'], unavailable: ['ban', 'warning', 'Unavailable'],
    paused: ['pause', '', 'Paused'], ready: ['play', '', 'Ready to open']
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

  function startButton(name) {
    var label = 'Open a tab run by ' + esc(name);
    return '<button type="button" class="sidebar-row-action" data-start-agent="' + esc(name) + '" aria-label="' + label +
      '" data-tooltip="' + label + '">' + nav().icon('message', 'sidebar-icon-sm') + '</button>';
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

  // Rows for one open tab: its own agent, then its workers.
  function tabRows(tabId) {
    var tab = tabs[tabId];
    var state = tabState(tab);
    var tokens = tabTokens(tabId);
    return row(state, tab.agent || 'Default agent', chip('tab') + (tokens ? '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num">' +
      tokensText(tokens) + '</span>' : ''), state === 'running' ? stopButton('Stop this turn', 'tab:' + tabId) : '') + workerRows(tabId);
  }

  // Rows for the subagents, then the workflows, an open tab launched.
  function workerRows(tabId) {
    var html = '';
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
    return '<div class="sidebar-agent-list">' + definitions.map(definitionCard).join('') + '</div>';
  }

  // Splits a description into its lead sentence, the remaining detail, and its boundary sentences.
  function describe(text) {
    var sentences = String(text || '').trim().split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
    var rest = sentences.slice(1);
    var isGuard = function(s) { return /^(Never|Read-only)\b/.test(s); };
    return { lead: sentences[0] || '', detail: rest.filter(function(s) { return !isGuard(s); }), guards: rest.filter(isGuard) };
  }

  // Tool access as a short readout plus the full sentence for its tooltip.
  function toolAccess(d) {
    var tools = d.tools || [], denied = d.disallowed || [];
    if (tools.length) return { text: nav().pad(tools.length) + ' tools', full: tools.join(', ') };
    if (denied.length) return { text: 'all -' + nav().pad(denied.length), full: 'All tools except ' + denied.join(', ') };
    return { text: 'all tools', full: 'All tools' };
  }

  function definitionCard(d) {
    var info = describe(d.description);
    var key = d.path || d.name;
    var open = !!expanded[key];
    var foldable = info.detail.length || info.guards.length;
    var access = toolAccess(d);
    var tone = typeof window.agentToneFor === 'function' ? window.agentToneFor(d.name, d.color) : '';
    var toggleLabel = open ? 'Show less' : 'Show more';
    var meta = chip(esc(d.model)) + (d.skills || []).map(function(s) { return chip('◆ ' + esc(s), 'skill'); }).join('') +
      '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num" data-tooltip="' + esc(access.full) + '">' + esc(access.text) + '</span>' +
      (foldable ? '<button type="button" class="sidebar-row-action sidebar-agent-fold" data-fold="' + esc(key) + '" aria-expanded="' + open +
        '" aria-label="' + toggleLabel + '" data-tooltip="' + toggleLabel + '">' + nav().icon('chevron', 'sidebar-icon-sm') + '</button>' : '');
    var more = !foldable || !open ? '' : '<div class="sidebar-agent-more">' +
      (info.detail.length ? '<p class="sidebar-agent-desc">' + esc(info.detail.join(' ')) + '</p>' : '') +
      info.guards.map(function(g) {
        return '<p class="sidebar-agent-guard">' + nav().icon('shield', 'sidebar-icon-sm') + '<span>' + esc(g) + '</span></p>';
      }).join('') +
      '<span class="sidebar-agent-source" data-tooltip="' + esc(d.path) + '">' + esc(d.scope) + ' / ' + esc(d.backend) + '</span></div>';
    return '<div class="sidebar-agent-row sidebar-agent-def"' + (tone ? ' data-agent-tone="' + tone + '"' : '') + '>' +
      '<div class="sidebar-agent-line"><span class="sidebar-agent-badge">' + nav().icon('user', 'sidebar-icon-sm') + '</span>' +
      '<span class="sidebar-agent-title">' + esc(d.name) + '</span>' + (d.startable ? startButton(d.name) : '') + '</div>' +
      (info.lead ? '<p class="sidebar-agent-lead">' + esc(info.lead) + '</p>' : '') + more +
      '<div class="sidebar-agent-meta">' + meta + '</div></div>';
  }

  function render() {
    if (!host || !nav()) return;
    host.innerHTML = subTabs() + (subTab === 'live' ? renderLive() : renderDefined());
    host.querySelectorAll('[data-sub]').forEach(function(btn) {
      btn.addEventListener('click', function() { subTab = btn.getAttribute('data-sub'); refresh(); });
    });
    wireStops(host);
    host.querySelectorAll('[data-start-agent]').forEach(function(btn) {
      btn.addEventListener('click', function() { if (typeof createTab === 'function') createTab(btn.getAttribute('data-start-agent')); });
    });
    host.querySelectorAll('[data-fold]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var key = btn.getAttribute('data-fold');
        expanded[key] = !expanded[key];
        render();
      });
    });
  }

  // Wires the stop buttons inside a rendered host; shared with the Bots view.
  function wireStops(root) {
    root.querySelectorAll('[data-stop]').forEach(function(btn) {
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
  return {
    track: track, settle: settle, runningCount: runningCount, refresh: refresh, redraw: redrawSoon,
    tabState: tabState, stateMark: stateMark, chip: chip, row: row, stopButton: stopButton, workerRows: workerRows, wireStops: wireStops,
    describe: describe, toolAccess: toolAccess
  };
})();
