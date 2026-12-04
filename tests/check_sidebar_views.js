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

console.log('sidebar views: ok');
