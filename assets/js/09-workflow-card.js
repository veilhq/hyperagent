// Workflow card: one card per background workflow, anchored at the bottom of the sidebar, fed by __acpWorkflowTask. It shows the
// run's state, spend against its budget, phases and agent rows, a stop control, and the result.
var workflowCards = {};
var WORKFLOW_CARD_RESULT_CHARS = 1500;
var WORKFLOW_ACTIVE_STATES =['running', 'pending', 'started'];

function workflowIsActive(state) {
  return WORKFLOW_ACTIVE_STATES.indexOf(state) > -1;
}

function workflowTokens(n) {
  if (typeof n !== 'number') return '-';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

// The figure the budget is enforced on: output tokens from the live transcripts, else the adapter's token count.
function workflowSpend(data) {
  return typeof data.spend === 'number' ? { value: data.spend, unit: 'output' } : { value: data.tokens, unit: 'tokens' };
}

function workflowSeconds(ms) {
  return typeof ms === 'number' ? (ms / 1000).toFixed(1) + 's' : '-';
}

function workflowEl(tag, className, text) {
  var el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}

function workflowCardShell(data) {
  var card = workflowEl('div', 'workflow-card');
  card.setAttribute('data-testid', 'workflow-card');
  var header = workflowEl('div', 'panel-header workflow-card-header');
  header.appendChild(workflowEl('span', 'workflow-card-name', ''));
  header.appendChild(workflowEl('span', 'workflow-card-counts', ''));
  header.appendChild(workflowEl('span', 'workflow-card-state', ''));
  var expand = workflowEl('button', 'workflow-card-close', '↗');
  expand.type = 'button';
  expand.title = 'Open full view';
  expand.setAttribute('data-testid', 'workflow-card-expand');
  expand.addEventListener('click', function(e) {
    e.stopPropagation();
    openWorkflowDetail(data.id);
  });
  header.appendChild(expand);
  var close = workflowEl('button', 'workflow-card-close', '×');
  close.type = 'button';
  close.title = 'Dismiss (the workflow keeps running)';
  close.addEventListener('click', function(e) {
    e.stopPropagation();
    if (workflowDetailId === data.id) closeWorkflowDetail();
    card.remove();
    delete workflowCards[data.id];
    if (window.SidebarNav) window.SidebarNav.refreshCount();
  });
  header.appendChild(close);
  header.addEventListener('click', function() { card.classList.toggle('collapsed'); });
  card.appendChild(header);
  card.appendChild(workflowEl('div', 'workflow-card-body'));
  var host = document.getElementById('sidebar-workflows');
  host.insertBefore(card, host.querySelector('.workflow-runs-link'));
  return card;
}

// Count of past runs on disk that are not a card in this window.
function workflowPastRunCount() {
  var live = {};
  Object.keys(workflowCards).forEach(function(id) {
    var data = workflowCards[id].data;
    if (data && data.runId) live[data.runId] = true;
  });
  return workflowRunList.filter(function(run) { return !live[run.runId]; }).length;
}

// The "Past runs NN" link, kept last in the workflows area and absent when there are none.
function renderWorkflowRunsLink() {
  var host = document.getElementById('sidebar-workflows');
  if (!host) return;
  var link = host.querySelector('.workflow-runs-link');
  var count = workflowPastRunCount();
  if (!count) {
    if (link) link.remove();
    return;
  }
  if (!link) {
    link = workflowEl('button', 'workflow-runs-link');
    link.type = 'button';
    link.setAttribute('data-testid', 'workflow-runs-link');
    link.appendChild(workflowIcon('history'));
    link.appendChild(workflowEl('span', 'workflow-runs-link-text', ''));
    link.addEventListener('click', openWorkflowHistory);
  }
  link.querySelector('.workflow-runs-link-text').textContent = 'Past runs ' + workflowPad(count);
  host.appendChild(link);
}

// Agent tallies for a run: total, done, still running, and agents that hit a permission block.
function workflowAgentCounts(data) {
  var agents = data.agents || [];
  var done = agents.filter(function(a) { return a.state === 'done'; }).length;
  var count = typeof data.agentCount === 'number' ? data.agentCount : agents.length;
  return {
    count: count,
    done: done,
    running: workflowIsActive(data.state) ? Math.max(count - done, 0) : 0,
    blocked: agents.filter(function(a) { return a.blocked > 0; }).length
  };
}

// Header chip with a Lucide glyph and a number; hidden by the caller at zero.
function workflowCountChip(tone, icon, n, label) {
  var chip = workflowEl('span', 'status-chip status-chip-outlined-muted workflow-card-count');
  chip.setAttribute('data-tone', tone);
  chip.setAttribute('data-testid', 'workflow-card-count-' + tone);
  chip.setAttribute('data-tooltip', label);
  chip.setAttribute('aria-label', label);
  chip.appendChild(workflowIcon(icon));
  chip.appendChild(workflowEl('span', null, String(n)));
  return chip;
}

// Running and blocked counts in the header, so a collapsed card still reports them.
// The running chip stands in for the "running" state word, leaving the name more room.
function renderWorkflowCounts(card, data) {
  var host = card.querySelector('.workflow-card-counts');
  var tally = workflowAgentCounts(data);
  card.querySelector('.workflow-card-state').hidden = !!tally.running && data.state === 'running' && !data.stopping;
  host.textContent = '';
  if (tally.running) {
    host.appendChild(workflowCountChip('running', 'loader', tally.running,
      tally.running + (tally.running === 1 ? ' agent' : ' agents') + ' running'));
  }
  if (tally.blocked) {
    host.appendChild(workflowCountChip('blocked', 'ban', tally.blocked,
      tally.blocked + (tally.blocked === 1 ? ' agent' : ' agents') + ' hit a permission block'));
  }
}

function workflowFacts(data) {
  var limits = data.limits || {};
  var facts = workflowEl('div', 'workflow-card-facts');
  var agents = data.agents || [];
  var tally = workflowAgentCounts(data);
  var done = tally.done, count = tally.count, running = tally.running;
  var parts = [];
  if (running) parts.push(running + ' running');
  if (count || agents.length) parts.push(done + '/' + count + ' done' + (limits.agentCap ? ' (cap ' + limits.agentCap + ')' : ''));
  var spent = workflowSpend(data);
  parts.push(workflowTokens(spent.value) + (limits.budget ? ' / ' + workflowTokens(limits.budget) : '') + ' ' + spent.unit);
  parts.push(workflowSeconds(data.durationMs));
  parts.forEach(function(text) { facts.appendChild(workflowEl('span', 'status-chip status-chip-outlined-muted', text)); });
  return facts;
}

// The glyph-tile state glyph; the parent row's data-state (running / done / idle) picks the mark.
function workflowStateGlyph() {
  var glyph = workflowEl('span', 'glyph-tile');
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

function workflowRows(data) {
  var list = workflowEl('div', 'workflow-card-agents');
  var agents = data.agents || [];
  var active = workflowIsActive(data.state);
  var phase = null;
  agents.forEach(function(agent) {
    if (agent.phase && agent.phase !== phase) {
      phase = agent.phase;
      list.appendChild(workflowEl('div', 'workflow-card-phase', phase));
    }
    var row = workflowEl('div', 'workflow-card-agent');
    row.setAttribute('data-state', agent.state === 'done' ? 'done' : (active ? 'running' : 'idle'));
    row.appendChild(workflowStateGlyph());
    var title = workflowEl('span', 'workflow-card-agent-label', agent.title || agent.label || 'agent');
    if (agent.label && agent.title && !agent.titleIsLabel) title.title = agent.label;
    row.appendChild(title);
    row.appendChild(workflowEl('span', 'workflow-card-agent-tokens', workflowTokens(agent.tokens)));
    list.appendChild(row);
  });
  if (!agents.length && data.lastTool && workflowIsActive(data.state)) {
    list.appendChild(workflowEl('div', 'workflow-card-phase', 'last: ' + data.lastTool));
  }
  return list;
}

function workflowStopButton(data) {
  var btn = workflowEl('button', 'action-button action-button-danger', data.stopping ? 'Stopping...' : 'Stop');
  btn.type = 'button';
  btn.disabled = !!data.stopping;
  btn.setAttribute('data-testid', 'workflow-card-stop');
  btn.addEventListener('click', function() {
    var a = window.pywebview && pywebview.api;
    if (a && a.stop_workflow) a.stop_workflow(data.id, data._tabId || null);
  });
  var wrap = workflowEl('div', 'workflow-card-actions');
  wrap.appendChild(btn);
  return wrap;
}

function renderWorkflowCard(card, data) {
  var active = workflowIsActive(data.state);
  card.setAttribute('data-state', data.stopping && active ? 'stopping' : data.state);
  card.querySelector('.workflow-card-name').textContent = data.name || 'workflow';
  card.querySelector('.workflow-card-state').textContent = data.stopping && active ? 'stopping' : data.state;
  renderWorkflowCounts(card, data);
  var body = card.querySelector('.workflow-card-body');
  body.textContent = '';
  if (data.description) body.appendChild(workflowEl('div', 'workflow-card-desc', data.description));
  body.appendChild(workflowFacts(data));
  body.appendChild(workflowRows(data));
  if (active && data.canStop) body.appendChild(workflowStopButton(data));
  if (!active && data.result) {
    var preview = data.result.length > WORKFLOW_CARD_RESULT_CHARS
      ? data.result.slice(0, WORKFLOW_CARD_RESULT_CHARS) + '\n... (open the full view for the rest)' : data.result;
    body.appendChild(workflowEl('pre', 'workflow-card-result', preview));
  }
}

// Show only the cards that belong to the active tab; drop cards whose tab is gone.
window._syncWorkflowCards = function() {
  Object.keys(workflowCards).forEach(function(id) {
    var entry = workflowCards[id];
    if (entry.tabId && typeof tabs !== 'undefined' && !tabs[entry.tabId]) {
      if (workflowDetailId === id) closeWorkflowDetail();
      entry.el.remove();
      delete workflowCards[id];
      return;
    }
    entry.el.hidden = !!entry.tabId && entry.tabId !== activeTabId;
    if (entry.el.hidden && workflowDetailId === id) closeWorkflowDetail();
  });
  if (window.SidebarNav) window.SidebarNav.refreshCount();
  if (window.sidebarAgents) window.sidebarAgents.redraw();
};

// Workflow cards shown for the active tab; the Workflows view count.
function visibleWorkflowCardCount() {
  return Object.keys(workflowCards).filter(function(id) { return !workflowCards[id].el.hidden; }).length;
}

// Toast for a launch, naming the tab when it is not the one in view.
function announceWorkflowLaunch(data) {
  if (!window.HvToast) return;
  var limits = data.limits || {};
  var tab = data._tabId && typeof tabs !== 'undefined' && tabs[data._tabId] && data._tabId !== activeTabId
    ? (tabs[data._tabId].title || 'Tab') + ': ' : '';
  window.HvToast.show({
    variant: 'info',
    title: tab + 'Workflow started: ' + (data.name || 'workflow'),
    message: 'cap ' + limits.agentCap + ' agents, budget +' + Math.round((limits.budget || 0) / 1000) + 'k tokens'
  });
  if (typeof _markUnread === 'function') _markUnread(data);
}

window.__acpWorkflowTask = function(data) {
  if (!data || !data.id) return;
  var entry = workflowCards[data.id];
  var wasActive = entry && entry.data ? workflowIsActive(entry.data.state) : false;
  if (!entry) {
    entry = workflowCards[data.id] = { el: workflowCardShell(data), tabId: data._tabId || null };
    if (workflowIsActive(data.state)) {
      announceWorkflowLaunch(data);
      if (typeof sidebar !== 'undefined' && !sidebar.classList.contains('open')) toggleSidebar();
      var ownTab = !data._tabId || typeof activeTabId === 'undefined' || data._tabId === activeTabId;
      if (ownTab && window.SidebarNav) window.SidebarNav.show('workflows');
    }
  }
  entry.data = data;
  renderWorkflowCard(entry.el, data);
  refreshWorkflowDetail(data.id, data);
  window._syncWorkflowCards();
  if (wasActive && !workflowIsActive(data.state)) loadWorkflowRuns();
  else renderWorkflowRunsLink();
};
