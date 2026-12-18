// Workflow detail: a full-page overlay opened from a workflow card's expand control or the Past runs link. A
// runs rail on the left lists live cards and past runs read back from disk; the main pane re-renders from the
// selected run's payload: budget meters, phases with agent cards and their step trails, script and result.
var workflowDetailId = null;
var workflowDetailEl = null;
var workflowDetailPast = null;
var workflowRunList = [];
var WORKFLOW_RESULT_MAX_CHARS = 300000;
var WORKFLOW_METER_CELLS = 20;
var WORKFLOW_METER_WARN = 0.8;
var WORKFLOW_STEP_PEEK = 6;
var WORKFLOW_STEP_CAP = 40;
var workflowDetailOpen = {};

// Lucide paths, drawn at stroke 2 with round caps by .workflow-detail-icon.
var WORKFLOW_ICONS = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  minus: '<path d="M5 12h14"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'
};
var WORKFLOW_TOOL_TONES = {
  read: 'in', knowledge: 'in', write: 'change', tasks: 'change', shell: 'exec', subagent: 'exec',
  web: 'ext', devops: 'ext', hyper: 'hyper'
};

function workflowIcon(name) {
  var box = workflowEl('span', 'workflow-detail-icon');
  box.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + (WORKFLOW_ICONS[name] || '') + '</svg>';
  return box;
}

function workflowPad(n) {
  return typeof n === 'number' ? (n < 10 ? '0' + n : String(n)) : '-';
}

// Category color of a tool name, matching the chat's tool cards.
function workflowToolTone(name) {
  var group = typeof toolGroup === 'function' ? toolGroup(name) : 'core';
  return WORKFLOW_TOOL_TONES[group] ? 'var(--tool-' + WORKFLOW_TOOL_TONES[group] + ')' : 'var(--text-muted)';
}

// valueText is a string, or [value, unit] to set the unit smaller beside the value.
// Optional inFlight lights extra cells past `used` in the dim accent (agents running but not finished).
function workflowMeter(label, used, total, valueText, inFlight, cells) {
  var cellCount = cells > 0 ? cells : WORKFLOW_METER_CELLS;
  var box = workflowEl('div', 'workflow-detail-meter');
  var head = workflowEl('div', 'workflow-detail-meter-head');
  head.appendChild(workflowEl('span', 'workflow-detail-meter-label', label));
  head.appendChild(workflowValue('workflow-detail-meter-value', valueText));
  box.appendChild(head);
  var ratio = total > 0 && typeof used === 'number' ? Math.min(used / total, 1) : 0;
  var flightRatio = total > 0 && inFlight > 0 ? Math.min(((used || 0) + inFlight) / total, 1) : ratio;
  var bar = workflowEl('div', 'viz-cell-bar');
  if (total > 0 && ratio >= WORKFLOW_METER_WARN) box.setAttribute('data-warn', 'true');
  var lit = Math.round(ratio * cellCount);
  var flight = Math.round(flightRatio * cellCount);
  for (var i = 0; i < cellCount; i++) {
    var cell = workflowEl('span', 'viz-cell' + (i < flight ? ' viz-cell-filled' : ''));
    if (i < lit) cell.style.background = 'var(--magnitude)';
    else if (i < flight) cell.style.background = 'var(--accent-dim)';
    bar.appendChild(cell);
  }
  box.appendChild(bar);
  return box;
}

function workflowValue(className, valueText) {
  if (!Array.isArray(valueText)) return workflowEl('span', className, valueText);
  var value = workflowEl('span', className, valueText[0]);
  if (valueText[1]) value.appendChild(workflowEl('span', 'workflow-detail-meter-unit', valueText[1]));
  return value;
}

function workflowStat(label, value) {
  var box = workflowEl('div', 'workflow-detail-stat');
  box.appendChild(workflowEl('span', 'workflow-detail-meter-label', label));
  box.appendChild(workflowValue('workflow-detail-stat-value', value));
  return box;
}

// Phases in script order (titles from the run), then any phase only seen on an agent row.
function workflowPhaseGroups(data) {
  var groups = [];
  var byTitle = {};
  function group(title) {
    var key = title || '';
    if (!byTitle[key]) {
      byTitle[key] = { title: key, agents: [] };
      groups.push(byTitle[key]);
    }
    return byTitle[key];
  }
  (data.phases || []).forEach(function(title) { group(title); });
  (data.agents || []).forEach(function(agent) { group(agent.phase).agents.push(agent); });
  return groups;
}

// done: all agents finished; running: something is in flight (or the run is live between agents);
// stopped: the run ended with agents unfinished; pending: no agents yet.
function workflowPhaseState(group, active) {
  if (!group.agents.length) return 'pending';
  var done = group.agents.filter(function(a) { return a.state === 'done'; }).length;
  if (done === group.agents.length) return 'done';
  return active ? 'running' : 'stopped';
}

// Open (or closed) state of a fold: the user's last choice, else the default for that state.
function workflowFoldOpen(key, fallback) {
  return key in workflowDetailOpen ? workflowDetailOpen[key] : fallback;
}

function workflowDetailPhase(group, active, index) {
  var state = workflowPhaseState(group, active);
  var section = document.createElement('details');
  section.className = 'workflow-detail-phase';
  section.setAttribute('data-state', state);
  var key = 'phase:' + group.title;
  section.open = workflowFoldOpen(key, active ? state === 'running' : state !== 'pending');
  section.addEventListener('toggle', function() { workflowDetailOpen[key] = section.open; });
  var done = group.agents.filter(function(a) { return a.state === 'done'; }).length;
  var tokens = group.agents.reduce(function(sum, a) { return sum + (typeof a.tokens === 'number' ? a.tokens : 0); }, 0);
  var span = group.agents.reduce(function(max, a) { return typeof a.durationMs === 'number' && a.durationMs > max ? a.durationMs : max; }, 0);
  var head = workflowEl('summary', 'workflow-detail-phase-head');
  head.appendChild(workflowEl('span', 'workflow-detail-phase-index', workflowPad(index + 1)));
  head.appendChild(workflowEl('span', 'workflow-detail-phase-title', group.title || 'No phase'));
  head.appendChild(workflowEl('span', 'workflow-detail-phase-state', state));
  head.appendChild(workflowEl('span', 'workflow-detail-phase-meta',
    group.agents.length
      ? workflowPad(done) + '/' + workflowPad(group.agents.length) + ' agents  ' + workflowTokens(tokens) + ' tokens' + (span ? '  ' + workflowSeconds(span) : '')
      : 'not started'));
  section.appendChild(head);
  var list = workflowEl('div', 'workflow-detail-phase-agents');
  group.agents.forEach(function(agent) { list.appendChild(workflowAgentRow(agent, active)); });
  section.appendChild(list);
  return section;
}

function workflowAgentState(agent, active) {
  return agent.state === 'done' ? 'done' : (active ? 'running' : 'idle');
}

// What a collapsed agent is doing now (running), or how it ended, in one line.
function workflowNowLine(agent, state) {
  var line = workflowEl('span', 'workflow-detail-agent-doing');
  var count = typeof agent.stepsTotal === 'number' ? agent.stepsTotal : agent.toolCalls;
  if (state === 'running') {
    if (!agent.lastTool) {
      line.appendChild(workflowEl('span', 'workflow-detail-agent-summary', 'starting'));
      return line;
    }
    var tool = workflowEl('span', 'workflow-detail-agent-tool', agent.lastTool);
    tool.style.color = workflowToolTone(agent.lastTool);
    line.appendChild(tool);
    line.appendChild(workflowEl('span', 'workflow-detail-agent-summary', agent.lastToolSummary || ''));
    return line;
  }
  if (typeof count === 'number') {
    line.appendChild(workflowEl('span', 'workflow-detail-agent-summary',
      (state === 'done' ? 'done in ' : 'stopped after ') + workflowPad(count) + ' steps'));
  }
  return line;
}

// One agent card: glyph, title with its script label, narration while running, now-line, tokens, time.
// Agents with transcript detail expand to their step trail and the Metrics, Prompt, and Result folds.
function workflowAgentRow(agent, active) {
  var live = typeof agent.turns === 'number';
  var state = workflowAgentState(agent, active);
  var block = workflowEl(live ? 'details' : 'div', 'workflow-detail-agent-block');
  block.setAttribute('data-state', state);
  if (live) {
    var key = 'agent:' + agent.id;
    block.open = workflowFoldOpen(key, state === 'running');
    block.addEventListener('toggle', function() { workflowDetailOpen[key] = block.open; });
  }
  var row = workflowEl(live ? 'summary' : 'div', 'workflow-detail-agent workflow-detail-agent-wide');
  row.setAttribute('data-state', state);
  row.appendChild(workflowStateGlyph());
  var head = workflowEl('span', 'workflow-detail-agent-head');
  var titleLine = workflowEl('span', 'workflow-detail-agent-title-line');
  titleLine.appendChild(workflowEl('span', 'workflow-detail-agent-title', agent.title || agent.label || 'agent'));
  if (agent.title && !agent.titleIsLabel && agent.label) {
    titleLine.appendChild(workflowEl('span', 'workflow-detail-agent-label', agent.label));
  }
  head.appendChild(titleLine);
  if (state === 'running' && agent.narration) head.appendChild(workflowEl('span', 'workflow-detail-agent-sub', agent.narration));
  row.appendChild(head);
  row.appendChild(live ? workflowNowLine(agent, state) : workflowEl('span', 'workflow-detail-agent-doing', ''));
  row.appendChild(workflowEl('span', 'workflow-detail-agent-num', workflowTokens(agent.tokens)));
  row.appendChild(workflowEl('span', 'workflow-detail-agent-num', workflowSeconds(agent.durationMs)));
  block.appendChild(row);
  if (live) block.appendChild(workflowAgentDetail(agent, state));
  return block;
}

// A fold whose body is text (pre-wrapped) or a node; prose sets the body in the reading face.
function workflowFold(key, label, body, prose) {
  var fold = document.createElement('details');
  fold.className = 'workflow-detail-fold';
  fold.open = !!workflowDetailOpen[key];
  fold.addEventListener('toggle', function() { workflowDetailOpen[key] = fold.open; });
  var summary = workflowEl('summary', 'workflow-detail-fold-label');
  summary.appendChild(workflowIcon('chevron'));
  summary.appendChild(document.createTextNode(label));
  fold.appendChild(summary);
  var content = workflowEl('div', 'workflow-detail-fold-text' + (prose ? ' workflow-detail-fold-prose' : ''));
  if (typeof body === 'string') content.textContent = body;
  else content.appendChild(body);
  fold.appendChild(content);
  return fold;
}

// Structured output (JSON, arrays) stays mono; anything else reads as prose.
function workflowIsStructured(text) {
  return /^\s*[\[{]/.test(text || '');
}

function workflowStepStatus(step, state) {
  if (step.blocked) return 'blocked';
  if (step.error) return 'error';
  if (step.done) return 'done';
  return state === 'running' ? 'running' : 'open';
}

var WORKFLOW_STEP_ICONS = { running: 'loader', error: 'x', blocked: 'ban', done: 'check', open: 'minus' };

// The step trail in a recessed well: the latest 6 tool steps (40 when expanded) with narration where it fell.
function workflowSteps(agent, state) {
  var well = workflowEl('div', 'workflow-detail-steps');
  var steps = agent.steps || [];
  var tools = steps.filter(function(s) { return s.tool; }).length;
  if (!steps.length) {
    well.appendChild(workflowEl('div', 'workflow-detail-steps-empty',
      state === 'running' ? 'No steps yet. The agent is reading its task.' : 'This agent took no steps.'));
    return well;
  }
  var key = 'steps:' + agent.id;
  var expanded = !!workflowDetailOpen[key];
  var limit = expanded ? WORKFLOW_STEP_CAP : WORKFLOW_STEP_PEEK;
  var start = 0;
  var seen = 0;
  for (var i = steps.length - 1; i >= 0; i--) {
    if (steps[i].tool) seen++;
    if (seen > limit) { start = i + 1; break; }
  }
  var total = typeof agent.stepsTotal === 'number' ? agent.stepsTotal : tools;
  var hiddenHere = tools - Math.min(tools, limit);
  var older = total - tools;
  function toggle(label) {
    var btn = workflowEl('button', 'workflow-detail-steps-more');
    btn.type = 'button';
    if (!expanded) btn.appendChild(workflowIcon('chevron'));
    btn.appendChild(document.createTextNode(label));
    btn.addEventListener('click', function(e) {
      e.preventDefault();
      workflowDetailOpen[key] = !expanded;
      renderWorkflowDetailCurrent();
    });
    return btn;
  }
  if (!expanded && hiddenHere) {
    well.appendChild(toggle('Show ' + workflowPad(hiddenHere) + ' earlier steps'));
  } else if (expanded) {
    var bar = workflowEl('div', 'workflow-detail-steps-earlier');
    bar.appendChild(toggle('Show fewer'));
    if (older > 0) bar.appendChild(workflowEl('span', '', workflowPad(older) + ' older steps not shown'));
    well.appendChild(bar);
  } else if (older > 0) {
    well.appendChild(workflowEl('div', 'workflow-detail-steps-earlier', workflowPad(older) + ' older steps not shown'));
  }
  steps.slice(start).forEach(function(step) {
    if (!step.tool) {
      var narr = workflowEl('div', 'workflow-detail-step-narr');
      narr.appendChild(workflowEl('span', ''));
      var narrIcon = workflowIcon('message');
      narrIcon.classList.add('workflow-detail-step-icon');
      narr.appendChild(narrIcon);
      narr.appendChild(workflowEl('p', '', step.narration));
      well.appendChild(narr);
      return;
    }
    var status = workflowStepStatus(step, state);
    var row = workflowEl('div', 'workflow-detail-step');
    row.setAttribute('data-status', status);
    row.appendChild(workflowEl('span', 'workflow-detail-step-idx', workflowPad(step.n)));
    var icon = workflowIcon(WORKFLOW_STEP_ICONS[status]);
    icon.classList.add('workflow-detail-step-icon');
    row.appendChild(icon);
    var tool = workflowEl('span', 'workflow-detail-step-tool', step.tool);
    tool.style.color = workflowToolTone(step.tool);
    row.appendChild(tool);
    var sum = workflowEl('span', 'workflow-detail-step-sum', step.summary || '');
    if (status === 'error' || status === 'blocked') {
      sum.appendChild(document.createTextNode(' '));
      sum.appendChild(workflowEl('span', 'workflow-detail-step-flag', status));
    }
    row.appendChild(sum);
    row.appendChild(workflowEl('span', 'workflow-detail-step-ms',
      typeof step.ms === 'number' ? workflowSeconds(step.ms) : (status === 'running' ? '...' : '-')));
    well.appendChild(row);
  });
  return well;
}

// Model, turns, cache, token, per-tool, and thinking stats, unchanged from the old expanded row.
function workflowAgentMetrics(agent) {
  var box = workflowEl('div', 'workflow-detail-agent-metrics');
  var stats = workflowEl('div', 'workflow-detail-agent-counts', [
    (agent.model || '-').replace(/^claude-/, '') + (agent.effort ? ' ' + agent.effort : ''),
    'turns ' + agent.turns,
    'tools ' + agent.toolCalls,
    'errors ' + (agent.errors || 0),
    'cache ' + (typeof agent.cacheHit === 'number' ? Math.round(agent.cacheHit * 100) + '%' : '-'),
    'output ' + workflowTokens(agent.outTokens)
  ].join('   '));
  if (agent.errors) stats.setAttribute('data-warn', 'true');
  box.appendChild(stats);
  var tools = agent.tools || {};
  var ms = agent.toolMs || {};
  var counts = Object.keys(tools).sort(function(a, b) { return tools[b] - tools[a]; });
  if (counts.length) {
    box.appendChild(workflowEl('div', 'workflow-detail-agent-counts', counts.map(function(name) {
      return name + ' ' + tools[name] + (ms[name] ? ' (' + workflowSeconds(ms[name]) + ')' : '');
    }).join('   ')));
  }
  var flags = [];
  if (agent.thinkingTurns) flags.push('thinking ' + agent.thinkingTurns + ' turns');
  if (agent.blocked) flags.push(agent.blocked + ' blocked');
  if (agent.stopReason) flags.push('stop ' + agent.stopReason);
  if (flags.length) {
    var line = workflowEl('div', 'workflow-detail-agent-counts', flags.join('   '));
    if (agent.blocked) line.setAttribute('data-warn', 'true');
    box.appendChild(line);
  }
  return box;
}

function workflowAgentDetail(agent, state) {
  var detail = workflowEl('div', 'workflow-detail-agent-detail');
  detail.appendChild(workflowSteps(agent, state));
  var folds = workflowEl('div', 'workflow-detail-folds');
  folds.appendChild(workflowFold('metrics:' + agent.id, 'Metrics', workflowAgentMetrics(agent)));
  if (agent.prompt) folds.appendChild(workflowFold('prompt:' + agent.id, 'Prompt', agent.prompt, true));
  if (agent.result) folds.appendChild(workflowFold('result:' + agent.id, 'Result', agent.result, !workflowIsStructured(agent.result)));
  detail.appendChild(folds);
  return detail;
}

// Live readout while the run has no agent rows: each label seen so far with the tokens spent while it was active.
function workflowActivity(rows, active) {
  var section = workflowEl('div', 'workflow-detail-phase');
  var head = workflowEl('div', 'workflow-detail-phase-head');
  head.appendChild(workflowEl('span', 'workflow-detail-phase-title', 'Activity'));
  head.appendChild(workflowEl('span', 'workflow-detail-phase-meta', workflowPad(rows.length) + ' seen'));
  section.appendChild(head);
  rows.forEach(function(r) {
    var row = workflowEl('div', 'workflow-detail-agent');
    row.setAttribute('data-state', active && r.current ? 'running' : 'done');
    row.appendChild(workflowStateGlyph());
    row.appendChild(workflowEl('span', 'workflow-detail-agent-label', r.label));
    row.appendChild(workflowEl('span', 'workflow-detail-agent-num', workflowTokens(r.tokens)));
    row.appendChild(workflowEl('span', 'workflow-detail-agent-num', ''));
    section.appendChild(row);
  });
  return section;
}

function workflowWhen(ms) {
  if (typeof ms !== 'number') return '';
  var d = new Date(ms);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + workflowPad(d.getHours()) + ':' + workflowPad(d.getMinutes());
}

// Live cards for this tab first, then past runs from disk that are not one of those cards.
function workflowRailItems() {
  var items = [];
  var liveRuns = {};
  Object.keys(workflowCards).forEach(function(id) {
    var entry = workflowCards[id];
    if (!entry.data || entry.el.hidden) return;
    if (entry.data.runId) liveRuns[entry.data.runId] = true;
    var agents = entry.data.agents || [];
    items.push({
      cardId: id, name: entry.data.name || 'workflow', state: entry.data.state,
      done: agents.filter(function(a) { return a.state === 'done'; }).length, agents: agents.length, when: 'now'
    });
  });
  workflowRunList.forEach(function(run) {
    if (liveRuns[run.runId]) return;
    items.push({
      runDir: run.runDir, runId: run.runId, name: run.name || run.runId,
      state: run.done >= run.agents && run.agents ? 'completed' : 'stopped',
      done: run.done, agents: run.agents, when: workflowWhen(run.startedAt)
    });
  });
  return items;
}

function workflowRail() {
  var rail = workflowEl('div', 'workflow-detail-runs');
  var items = workflowRailItems();
  var head = workflowEl('div', 'workflow-detail-runs-head');
  head.appendChild(workflowEl('span', 'workflow-detail-meter-label', 'Workflow runs'));
  head.appendChild(workflowEl('span', 'workflow-detail-meter-label', workflowPad(items.length)));
  rail.appendChild(head);
  var list = workflowEl('div', 'workflow-detail-runs-list');
  items.forEach(function(item) {
    var btn = workflowEl('button', 'workflow-detail-run-item');
    btn.type = 'button';
    var current = item.cardId ? item.cardId === workflowDetailId
      : !!(workflowDetailPast && workflowDetailPast.runId === item.runId && !workflowDetailId);
    if (current) btn.setAttribute('aria-current', 'true');
    var name = workflowEl('span', 'workflow-detail-run-name');
    name.appendChild(workflowEl('span', 'workflow-detail-run-title', item.name));
    var word = workflowEl('span', 'workflow-detail-run-state', item.state);
    word.setAttribute('data-state', item.state);
    name.appendChild(word);
    btn.appendChild(name);
    var meta = workflowEl('span', 'workflow-detail-run-meta');
    meta.appendChild(workflowEl('span', '', item.when));
    meta.appendChild(workflowEl('span', '', workflowPad(item.done) + '/' + workflowPad(item.agents) + ' agents'));
    btn.appendChild(meta);
    btn.addEventListener('click', function() {
      if (item.cardId) showWorkflowCard(item.cardId);
      else showWorkflowRun(item);
    });
    list.appendChild(btn);
  });
  if (!items.length) list.appendChild(workflowEl('div', 'workflow-detail-steps-empty', 'No workflow runs in this workspace yet.'));
  rail.appendChild(list);
  return rail;
}

function renderWorkflowDetail(data) {
  var panel = workflowDetailEl.querySelector('.workflow-detail-panel');
  var oldBody = panel.querySelector('.workflow-detail-body');
  var oldRail = panel.querySelector('.workflow-detail-runs-list');
  var scroll = oldBody ? oldBody.scrollTop : 0;
  var railScroll = oldRail ? oldRail.scrollTop : 0;
  panel.textContent = '';
  var frame = workflowEl('div', 'workflow-detail-frame');
  frame.appendChild(workflowRail());
  var main = workflowEl('div', 'workflow-detail-main');
  frame.appendChild(main);
  panel.appendChild(frame);
  var active = workflowIsActive(data.state) && !data.readOnly;
  var limits = data.limits || {};
  var state = data.stopping && active ? 'stopping' : data.state;
  panel.setAttribute('data-state', state);

  var header = workflowEl('div', 'workflow-detail-header');
  var kicker = workflowEl('div', 'workflow-detail-kicker');
  kicker.appendChild(workflowEl('span', '', 'Workflow'));
  kicker.appendChild(workflowEl('span', 'workflow-detail-state', state));
  if (data.readOnly && data._when) kicker.appendChild(workflowEl('span', 'workflow-detail-when', 'past run  ' + data._when));
  var close = workflowEl('button', 'workflow-detail-close', String.fromCharCode(215));
  close.type = 'button';
  close.title = 'Close (Esc)';
  close.setAttribute('data-testid', 'workflow-detail-close');
  close.addEventListener('click', closeWorkflowDetail);
  kicker.appendChild(close);
  header.appendChild(kicker);
  header.appendChild(workflowEl('div', 'workflow-detail-title', data.name || 'workflow'));
  if (data.description) header.appendChild(workflowEl('div', 'workflow-detail-desc', data.description));
  main.appendChild(header);

  var body = workflowEl('div', 'workflow-detail-body');
  var agents = data.agents || [];
  var done = agents.filter(function(a) { return a.state === 'done'; }).length;
  var count = typeof data.agentCount === 'number' ? data.agentCount : (agents.length || (data.activity || []).length);
  var running = active ? Math.max(count - done, 0) : 0;
  var meters = workflowEl('div', 'workflow-detail-meters');
  var spent = workflowSpend(data);
  meters.appendChild(workflowMeter(spent.unit === 'output' ? 'Output' : 'Tokens', spent.value, limits.budget,
    [workflowTokens(spent.value), limits.budget ? ' / ' + workflowTokens(limits.budget) : '']));
  meters.appendChild(workflowMeter('Agents', done, limits.agentCap || count,
    [workflowPad(done) + '/' + workflowPad(count), ' done' + (running ? ', ' + workflowPad(running) + ' running' : '') +
      (limits.agentCap ? ', cap ' + workflowPad(limits.agentCap) : '')], running, limits.agentCap || count));
  meters.appendChild(workflowStat('Elapsed', workflowSeconds(data.durationMs)));
  meters.appendChild(workflowStat('Tool uses', typeof data.toolUses === 'number' ? workflowPad(data.toolUses) : '-'));
  body.appendChild(meters);

  var groups = workflowPhaseGroups(data);
  var activity = data.activity || [];
  if (agents.length || (groups.length && !activity.length)) {
    var phases = workflowEl('div', 'workflow-detail-phases');
    groups.forEach(function(g, i) { phases.appendChild(workflowDetailPhase(g, active, i)); });
    body.appendChild(phases);
  } else if (activity.length) {
    body.appendChild(workflowActivity(activity, active));
  } else if (data.lastTool && active) {
    body.appendChild(workflowEl('div', 'workflow-detail-note', 'last tool: ' + data.lastTool));
  }

  var runFolds = workflowEl('div', 'workflow-detail-folds');
  if (data.script && data.script.text) {
    runFolds.appendChild(workflowFold('script', 'Script  ' + (data.script.name || ''), data.script.text));
  }
  if (!active && data.result) {
    var resultText = data.result.length >= WORKFLOW_RESULT_MAX_CHARS
      ? data.result + '\n\n(Result cut at ' + WORKFLOW_RESULT_MAX_CHARS + ' characters.)' : data.result;
    runFolds.appendChild(workflowFold('result', 'Result', resultText, !workflowIsStructured(data.result)));
  }
  if (runFolds.childNodes.length) body.appendChild(runFolds);
  main.appendChild(body);

  if (active && data.canStop) {
    var footer = workflowEl('div', 'workflow-detail-actions');
    var stop = workflowStopButton(data);
    footer.appendChild(stop.firstChild);
    main.appendChild(footer);
  } else if (data.readOnly) {
    var note = workflowEl('div', 'workflow-detail-actions');
    note.appendChild(workflowEl('span', 'workflow-detail-readonly', "Read back from the run's transcripts on disk. Nothing extra is stored."));
    main.appendChild(note);
  }
  body.scrollTop = scroll;
  var rail = panel.querySelector('.workflow-detail-runs-list');
  if (rail) rail.scrollTop = railScroll;
}

// Re-render whichever run the overlay is showing.
function renderWorkflowDetailCurrent() {
  if (!workflowDetailEl) return;
  var entry = workflowDetailId ? workflowCards[workflowDetailId] : null;
  var data = entry ? entry.data : workflowDetailPast && workflowDetailPast.data;
  if (data) renderWorkflowDetail(data);
}

function workflowDetailKey(e) {
  if (e.key === 'Escape') closeWorkflowDetail();
}

function workflowDetailShell() {
  if (workflowDetailEl) return;
  var overlay = workflowEl('div', 'modal-overlay workflow-detail-overlay');
  overlay.setAttribute('data-testid', 'workflow-detail');
  overlay.appendChild(workflowEl('div', 'modal-panel workflow-detail-panel'));
  overlay.addEventListener('mousedown', function(e) { if (e.target === overlay) closeWorkflowDetail(); });
  document.body.appendChild(overlay);
  workflowDetailEl = overlay;
  document.addEventListener('keydown', workflowDetailKey);
  requestAnimationFrame(function() { overlay.classList.add('visible'); });
}

// Refresh the rail's past runs from disk, then re-render.
function loadWorkflowRuns() {
  var api = window.pywebview && pywebview.api;
  if (!api || !api.list_workflow_runs) return;
  api.list_workflow_runs(typeof activeTabId !== 'undefined' ? activeTabId : null).then(function(runs) {
    workflowRunList = runs || [];
    if (typeof renderWorkflowRunsLink === 'function') renderWorkflowRunsLink();
    renderWorkflowDetailCurrent();
  });
}

function showWorkflowCard(id) {
  var entry = workflowCards[id];
  if (!entry || !entry.data) return;
  if (workflowDetailId !== id) workflowDetailOpen = {};
  workflowDetailId = id;
  workflowDetailPast = null;
  renderWorkflowDetailCurrent();
}

// Open a past run read-only; its payload is read once from disk.
function showWorkflowRun(item) {
  var api = window.pywebview && pywebview.api;
  if (!api || !api.open_workflow_run) return;
  api.open_workflow_run(item.runDir).then(function(data) {
    if (!data || !workflowDetailEl) return;
    data._when = item.when;
    workflowDetailOpen = {};
    workflowDetailId = null;
    workflowDetailPast = { runId: item.runId, data: data };
    renderWorkflowDetailCurrent();
  });
}

function openWorkflowDetail(id) {
  var entry = workflowCards[id];
  if (!entry || !entry.data) return;
  workflowDetailShell();
  showWorkflowCard(id);
  loadWorkflowRuns();
}

// Open the overlay on the run history: the live card when there is one, else the newest past run.
function openWorkflowHistory() {
  var live = Object.keys(workflowCards).filter(function(id) { return workflowCards[id].data && !workflowCards[id].el.hidden; });
  if (live.length) {
    openWorkflowDetail(live[live.length - 1]);
    return;
  }
  var item = workflowRailItems()[0];
  if (!item) return;
  workflowDetailShell();
  showWorkflowRun(item);
  loadWorkflowRuns();
}

function closeWorkflowDetail() {
  document.removeEventListener('keydown', workflowDetailKey);
  if (workflowDetailEl) workflowDetailEl.remove();
  workflowDetailEl = null;
  workflowDetailId = null;
  workflowDetailPast = null;
}

// Called by the card whenever its payload changes; the rail follows live cards too.
function refreshWorkflowDetail(id, data) {
  if (!workflowDetailEl) return;
  if (workflowDetailId === id) renderWorkflowDetail(data);
  else renderWorkflowDetailCurrent();
}

if (window.pywebview && window.pywebview.api) {
  loadWorkflowRuns();
} else {
  window.addEventListener('pywebviewready', loadWorkflowRuns);
}
