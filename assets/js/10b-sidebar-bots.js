/* ===== Hyperagent: Sidebar Bots view ===== */
// Goal docs that name a custom agent; opening one starts a tab run by that agent with its goal as the first prompt.

var sidebarBots = (function() {
  var host = document.getElementById('sidebar-view-bots');
  var bots = null;
  var opening = {};
  var SKIP_ICON = '<svg class="sidebar-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
    ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></svg>';

  function nav() { return window.SidebarNav; }
  function agents() { return window.sidebarAgents; }
  function esc(text) { return HvUtils.escapeHtml(String(text == null ? '' : text)); }

  // The open tab running this bot's goal, or null.
  function tabFor(slug) {
    if (typeof tabs === 'undefined') return null;
    var ids = Object.keys(tabs);
    for (var i = 0; i < ids.length; i++) if (tabs[ids[i]] && tabs[ids[i]].bot === slug) return ids[i];
    return null;
  }

  function botState(bot, tabId) {
    if (tabId) return agents().tabState(tabs[tabId]);
    if (bot.unavailable) return 'unavailable';
    var status = (bot.status || '').toLowerCase();
    return status === 'done' ? 'done' : status === 'paused' ? 'paused' : 'ready';
  }

  function openButton(bot, tabId) {
    var label = tabId ? 'Switch to this bot\'s tab' : 'Open this bot in a new tab';
    return '<button type="button" class="sidebar-row-action" data-open-bot="' + esc(bot.slug) + '" aria-label="' + label +
      '" data-tooltip="' + label + '" data-testid="bot-open">' + nav().icon('message', 'sidebar-icon-sm') + '</button>';
  }

  // Opens a new tab whose first prompt tells the bot its drafts are pre-approved; hidden once a tab is open.
  function skipButton(bot) {
    var label = 'Open with approvals skipped';
    return '<button type="button" class="sidebar-row-action" data-open-bot-skip="' + esc(bot.slug) + '" aria-label="' + label +
      '" data-tooltip="' + label + '" data-testid="bot-open-skip">' + SKIP_ICON + '</button>';
  }

  // Marks a tab whose drafts were pre-approved at bot start.
  function markSkipped(tabId) {
    var el = tabs[tabId] && tabs[tabId].el;
    if (!el || el.querySelector('.sidebar-tab-skip-mark')) return;
    var mark = document.createElement('span');
    mark.className = 'sidebar-tab-skip-mark';
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', 'Approvals skipped');
    mark.setAttribute('data-tooltip', 'Approvals skipped');
    mark.setAttribute('data-testid', 'tab-approvals-skipped');
    mark.innerHTML = SKIP_ICON;
    var close = el.querySelector('.sidebar-tab-item-close');
    el.insertBefore(mark, close);
    el.classList.add('approvals-skipped');
  }

  // A check-in date as an age: today, yesterday, 3d ago; older than a month shows the date.
  function checkinAge(date, now) {
    if (!date) return 'no check-in';
    var parts = date.split('-').map(Number);
    var then = new Date(parts[0], parts[1] - 1, parts[2]);
    now = now || new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var days = Math.round((today - then) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    return days <= 30 ? days + 'd ago' : date;
  }

  // One cell per milestone, filled for each one ticked off.
  function progress(bot) {
    if (!bot.total) return '';
    var cells = '';
    for (var i = 0; i < bot.total; i++) cells += '<span class="viz-cell' + (i < bot.done ? ' viz-cell-filled' : '') + '"></span>';
    var label = nav().pad(bot.done) + ' of ' + nav().pad(bot.total) + ' milestones done';
    return '<div class="sidebar-bot-progress" role="img" aria-label="' + label + '" data-tooltip="' + label + '">' +
      '<div class="viz-cell-bar">' + cells + '</div><span class="sidebar-agent-num">' + nav().pad(bot.done) + '/' + nav().pad(bot.total) + '</span></div>';
  }

  function botRow(bot) {
    var a = agents();
    var tabId = tabFor(bot.slug);
    var state = botState(bot, tabId);
    var action = (state === 'running' ? a.stopButton('Stop this turn', 'tab:' + tabId) : '') +
      (bot.unavailable ? '' : (tabId ? '' : skipButton(bot)) + openButton(bot, tabId));
    var tone = typeof window.agentToneFor === 'function' ? window.agentToneFor(bot.agent, bot.color) : '';
    var body = bot.unavailable
      ? '<p class="sidebar-agent-desc sidebar-view-warning">' + esc(bot.unavailable) + '</p>'
      : bot.next ? '<div class="sidebar-bot-next"><span class="sidebar-bot-label">Next</span><p class="sidebar-agent-lead">' + esc(bot.next) + '</p></div>' : '';
    var skipped = tabId && tabs[tabId].skipApproval;
    var foot = a.stateMark(state) + '<span class="sidebar-bot-state" data-state="' + state + '">' + esc(state.replace('-', ' ')) + '</span>' +
      (bot.standing ? '<span class="sidebar-bot-standing" role="img" aria-label="Standing goal" data-tooltip="Standing goal - runs every cycle">' +
        nav().icon('repeat', 'sidebar-icon-sm') + '</span>' : '') +
      (skipped ? a.chip('approvals skipped', 'warning') : '') +
      '<span class="sidebar-agent-grow"></span><span class="sidebar-agent-num" data-tooltip="Last check-in ' + esc(bot.checkin || 'never') + '">' +
      nav().icon('clock', 'sidebar-icon-sm') + ' ' + esc(checkinAge(bot.checkin)) + '</span>';
    return '<div class="sidebar-agent-row sidebar-agent-def sidebar-bot-row" data-testid="bot-row"' + (tone ? ' data-agent-tone="' + tone + '"' : '') + '>' +
      '<div class="sidebar-agent-line"><span class="sidebar-agent-badge" data-tooltip="' + esc(bot.path) + '">' + nav().icon('bot', 'sidebar-icon-sm') + '</span>' +
      '<div class="sidebar-bot-head"><span class="sidebar-agent-title">' + esc(bot.title) + '</span>' +
      '<span class="sidebar-bot-agent">' + esc(bot.agent) + '</span></div>' + action + '</div>' +
      body + progress(bot) + '<div class="sidebar-agent-meta">' + foot + '</div></div>' + (tabId ? a.workerRows(tabId) : '');
  }

  function render() {
    if (!host || !nav() || !agents()) return;
    if (bots === null) host.innerHTML = '<p class="sidebar-view-empty">Loading bots...</p>';
    else if (!bots.length) {
      host.innerHTML = '<p class="sidebar-view-empty">No bots. A goal in .hyperspace/goals becomes a bot when its metadata names an agent with an Agent line.</p>';
    } else {
      host.innerHTML = '<div class="sidebar-agent-list">' + bots.map(botRow).join('') + '</div>';
    }
    agents().wireStops(host);
    host.querySelectorAll('[data-open-bot]').forEach(function(btn) {
      btn.addEventListener('click', function() { open(btn.getAttribute('data-open-bot')); });
    });
    host.querySelectorAll('[data-open-bot-skip]').forEach(function(btn) {
      btn.addEventListener('click', function() { open(btn.getAttribute('data-open-bot-skip'), true); });
    });
  }

  // Switches to the bot's open tab, or opens a fresh tab run by its agent and queues the goal prompt.
  // skipApproval only applies to a fresh tab; an open tab keeps the approval mode it started with.
  function open(slug, skipApproval) {
    var existing = tabFor(slug);
    if (existing) { switchTab(existing); return; }
    var api = window.pywebview && pywebview.api;
    if (!api || !api.open_bot || opening[slug]) return;
    opening[slug] = true;
    api.open_bot(slug, !!skipApproval).then(function(bot) {
      if (!bot || bot.error) { delete opening[slug]; return; }
      return api.create_tab(bot.agent).then(function(tabId) {
        delete opening[slug];
        if (!tabId) return;
        _addTabToUI(tabId, bot.title);
        tabs[tabId].agent = bot.agent;
        tabs[tabId].bot = slug;
        tabs[tabId].botPrompt = bot.prompt;
        if (bot.skipApproval) { tabs[tabId].skipApproval = true; markSkipped(tabId); }
        switchTab(tabId);
        render();
      });
    }).catch(function() { delete opening[slug]; });
  }

  // Sends a bot tab's goal prompt the first time its agent is ready.
  function sendGoalPrompt(tabId) {
    var tab = tabs[tabId];
    var text = tab.botPrompt;
    tab.botPrompt = null;
    var draw = function() { appendUser(text, []); };
    if (tabId === activeTabId) draw();
    else _withTabContext(tabId, draw);
    pywebview.api.send_prompt(text, null, tabId);
  }

  function refresh() {
    if (window.pywebview && pywebview.api && pywebview.api.list_bots) {
      pywebview.api.list_bots().then(function(found) {
        bots = found || [];
        if (nav() && nav().current() === 'bots') { render(); nav().refreshCount(); }
      });
    }
    render();
  }

  var redrawTimer = null;
  // Redraws from the cached list at most a few times a second while the view is on screen.
  function redrawSoon() {
    if (!nav() || nav().current() !== 'bots' || redrawTimer) return;
    redrawTimer = setTimeout(function() {
      redrawTimer = null;
      if (nav().isOpen() && bots !== null) render();
    }, 250);
  }

  var prevStateChange = window.__acpStateChange;
  window.__acpStateChange = function(data) {
    if (prevStateChange) prevStateChange(data);
    var tabId = data && data._tabId;
    if (tabId && tabs[tabId] && tabs[tabId].botPrompt && data.state === 'ready') sendGoalPrompt(tabId);
    redrawSoon();
  };
  var prevUpdate = window.__acpUpdate;
  window.__acpUpdate = function(update) {
    if (prevUpdate) prevUpdate(update);
    redrawSoon();
  };
  var prevTurnEnd = window.__acpTurnEnd;
  window.__acpTurnEnd = function(data) {
    if (prevTurnEnd) prevTurnEnd(data);
    redrawSoon();
  };

  if (nav()) nav().register('bots', { refresh: refresh, count: function() { return bots ? bots.length : 0; } });
  return { open: open, refresh: refresh, tabFor: tabFor, botState: botState, checkinAge: checkinAge };
})();
