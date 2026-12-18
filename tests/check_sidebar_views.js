// Checks session day grouping and the dormant fold (04-sidebar.js) and subagent tracking (10-sidebar-agents.js).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function node() {
  return {
    className: '', innerHTML: '', style: {}, children: [],
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {},
    appendChild(c) { this.children.push(c); return c; }, querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}
const sandbox = {
  document: {
    getElementById: () => null, createElement: node, body: node(),
    addEventListener() {}, querySelectorAll: () => [],
  },
  addEventListener() {},
  HvUtils: { escapeHtml: (s) => String(s) },
  activeTabId: 't1',
  tabs: {},
  claudeToolName: (u) => (u._meta && u._meta.claudeCode && u._meta.claudeCode.toolName) || '',
  parentToolUseId: (u) => (u._meta && u._meta.claudeCode && u._meta.claudeCode.parentToolUseId) || null,
  setTimeout: () => 0, clearTimeout() {}, Date,
};
sandbox.window = sandbox;
vm.createContext(sandbox);
const js = (name) => fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', name), 'utf8');
vm.runInContext(js('04-sidebar.js'), sandbox);
vm.runInContext(js('10-sidebar-agents.js'), sandbox);

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exit(1); } }

// Noon local time keeps "today" and "yesterday" stable across time zones.
const now = new Date(2026, 11, 3, 12, 0, 0).getTime();
const hoursAgo = (h) => new Date(now - h * 3600 * 1000).toISOString();
const sessions = [
  { id: 'a', updated: hoursAgo(1) },
  { id: 'b', updated: hoursAgo(20) },
  { id: 'c', updated: hoursAgo(24 * 3) },
  { id: 'd', updated: hoursAgo(24 * 8) },
  { id: 'e', updated: hoursAgo(24 * 30), pinned: true },
  { id: 'f', updated: '' },
];
const groups = sandbox._groupSessions(sessions, now);
const ids = (list) => list.map((s) => s.id).join(',');
assert(ids(groups.pinned) === 'e', 'pinned sessions lead and never fold: ' + ids(groups.pinned));
assert(ids(groups.today) === 'a', 'today: ' + ids(groups.today));
assert(ids(groups.yesterday) === 'b', 'yesterday: ' + ids(groups.yesterday));
assert(ids(groups.earlier) === 'c,f', 'earlier keeps undated rows: ' + ids(groups.earlier));
assert(ids(groups.dormant) === 'd', 'idle 7+ days folds into dormant: ' + ids(groups.dormant));

// Subagent launch, a child tool call, then completion.
const agents = sandbox.sidebarAgents;
const call = (extra) => Object.assign({ _tabId: 't1', _meta: { claudeCode: {} } }, extra);
assert(agents.track(call({ sessionUpdate: 'tool_call', toolCallId: 'x1', status: 'pending',
  rawInput: { subagent_type: 'Explore', description: 'Find the nav' }, _meta: { claudeCode: { toolName: 'Agent' } } })), 'subagent launch tracked');
assert(agents.track(call({ sessionUpdate: 'tool_call', toolCallId: 'r1', _meta: { claudeCode: { toolName: 'Read', parentToolUseId: 'x1' } } })), 'child call counted');
assert(!agents.track(call({ sessionUpdate: 'tool_call', toolCallId: 'r2', _meta: { claudeCode: { toolName: 'Read' } } })), 'plain tool call ignored');
sandbox.tabs.t1 = { title: 'Tab', state: 'ready', el: { classList: { contains: () => false } } };
assert(agents.runningCount() === 1, 'running subagent counted: ' + agents.runningCount());
agents.track(call({ sessionUpdate: 'tool_call_update', toolCallId: 'x1', status: 'completed' }));
assert(agents.runningCount() === 0, 'finished subagent no longer running');
agents.track(call({ sessionUpdate: 'tool_call', toolCallId: 'x2', status: 'in_progress', _meta: { claudeCode: { toolName: 'Task' } } }));
agents.settle('t1');
assert(agents.runningCount() === 0, 'turn end settles an unclosed subagent');
agents.track(call({ sessionUpdate: 'tool_call_update', toolCallId: 'x2', status: 'in_progress' }));
assert(agents.runningCount() === 0, 'a late update after turn end does not reopen a settled subagent');
agents.track(call({ sessionUpdate: 'tool_call', toolCallId: 'x3', status: 'in_progress', _meta: { claudeCode: { toolName: 'Agent' } } }));
assert(agents.runningCount() === 1, 'a subagent launched after the turn end still counts as running');

// Bots view: tab lookup, row state, and the goal prompt sent once when the bot's tab is ready.
vm.runInContext(js('10b-sidebar-bots.js'), sandbox);
const botsView = sandbox.sidebarBots;
sandbox.tabs.t1.bot = 'ship-it';
assert(botsView.tabFor('ship-it') === 't1', 'open bot tab found');
assert(botsView.tabFor('other') === null, 'bot without a tab');
assert(botsView.botState({ status: 'Active' }, 't1') === 'idle', 'open bot takes its tab state');
assert(botsView.botState({ status: 'Active' }, null) === 'ready', 'active bot ready to open');
assert(botsView.botState({ status: 'Paused' }, null) === 'paused', 'paused bot');
assert(botsView.botState({ status: 'Done' }, null) === 'done', 'done bot');
assert(botsView.botState({ status: 'Active', unavailable: 'No agent' }, null) === 'unavailable', 'unavailable bot');

const sent = [];
const drawn = [];
sandbox.pywebview = { api: { send_prompt: (text, images, tabId) => sent.push([text, tabId]) } };
sandbox.appendUser = (text) => drawn.push(text);
sandbox._withTabContext = (tabId, fn) => fn();
sandbox.tabs.t2 = { title: 'Bot', state: 'starting', botPrompt: 'Read the goal', el: { classList: { contains: () => false } } };
sandbox.__acpStateChange({ _tabId: 't2', state: 'starting' });
assert(sent.length === 0, 'goal prompt waits for the tab to be ready');
sandbox.__acpStateChange({ _tabId: 't2', state: 'ready' });
assert(sent.length === 1 && sent[0][0] === 'Read the goal' && sent[0][1] === 't2', 'goal prompt sent to the bot tab: ' + JSON.stringify(sent));
assert(drawn.length === 1, 'goal prompt shown in the transcript');
sandbox.__acpStateChange({ _tabId: 't2', state: 'ready' });
assert(sent.length === 1, 'goal prompt sent only once');

// Opening with approvals skipped passes the flag through and marks the new tab.
const opened = [];
const marks = [];
sandbox.pywebview.api.open_bot = (slug, skip) => { opened.push([slug, skip]); return Promise.resolve({ agent: 'finder', title: 'Bot', prompt: 'p', skipApproval: skip }); };
sandbox.pywebview.api.create_tab = () => Promise.resolve('t3');
sandbox._addTabToUI = (tabId) => {
  sandbox.tabs[tabId] = { title: 'Bot', state: 'starting', el: {
    classList: { contains: () => false, add: (c) => marks.push(c) },
    querySelector: () => null, insertBefore: (m) => marks.push(m.className),
  } };
};
sandbox.switchTab = () => {};

// Agent definition cards: lead sentence, folded detail, boundary sentences, tool access readout.
const described = agents.describe('Fixes bugs. Reads the report, e.g. the list. Runs tests. Never runs a git write. Read-only on docs.');
assert(described.lead === 'Fixes bugs.', 'lead is the first sentence: ' + described.lead);
assert(described.detail.length === 2 && described.detail[1] === 'Runs tests.', 'detail keeps the middle sentences: ' + JSON.stringify(described.detail));
assert(described.guards.length === 2 && described.guards[0] === 'Never runs a git write.', 'guards collect boundary sentences');
assert(agents.describe('').lead === '' && !agents.describe('').detail.length, 'empty description is empty');
const savedNav = sandbox.SidebarNav;
sandbox.SidebarNav = { pad: (n) => (n < 10 ? '0' + n : String(n)) };
assert(agents.toolAccess({ tools: ['Read', 'Grep'] }).text === '02 tools', 'explicit tool list counts');
assert(agents.toolAccess({ tools: [], disallowed: ['NotebookEdit'] }).full === 'All tools except NotebookEdit', 'denied tools read as exceptions');
assert(agents.toolAccess({}).text === 'all tools', 'no list means every tool');
sandbox.SidebarNav = savedNav;

// Bot check-in age reads relative to today, falling back to the date past a month.
const day = new Date(2026, 11, 9, 15, 0, 0);
assert(botsView.checkinAge('2026-12-09', day) === 'today', 'same day is today');
assert(botsView.checkinAge('2026-12-08', day) === 'yesterday', 'one day back is yesterday');
assert(botsView.checkinAge('2026-12-02', day) === '7d ago', 'a week back counts days');
assert(botsView.checkinAge('2026-10-01', day) === '2026-10-01', 'older than a month shows the date');
assert(botsView.checkinAge('', day) === 'no check-in', 'missing check-in');

botsView.open('skip-bot', true);
Promise.resolve().then(() => null).then(() => null).then(() => null).then(() => {
  assert(opened.length === 1 && opened[0][1] === true, 'open_bot receives the skip flag: ' + JSON.stringify(opened));
  assert(sandbox.tabs.t3 && sandbox.tabs.t3.skipApproval === true, 'tab remembers approvals were skipped');
  assert(marks.indexOf('sidebar-tab-skip-mark') > -1 && marks.indexOf('approvals-skipped') > -1, 'tab shows the skip mark: ' + JSON.stringify(marks));
  botsView.open('skip-bot', false);
  assert(opened.length === 1, 'an open bot tab is switched to, not reopened');
  console.log('sidebar views: ok');
});
