// Exercises the workflow card header counts in 09-workflow-card.js against a small stubbed DOM.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function node(tag) {
  const attrs = {};
  const el = {
    tagName: tag, className: '', children: [], hidden: false, _text: '',
    classList: { toggle() {}, contains: () => false },
    setAttribute: (k, v) => { attrs[k] = v; },
    getAttribute: (k) => attrs[k],
    addEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    remove() {},
    querySelector(sel) { return find(this, sel.slice(1)); },
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
    set textContent(v) { this._text = v; this.children = []; },
  };
  return el;
}
function find(root, cls) {
  for (const c of root.children) {
    if ((' ' + c.className + ' ').indexOf(' ' + cls + ' ') > -1) return c;
    const hit = find(c, cls);
    if (hit) return hit;
  }
  return null;
}

const host = node('div');
const sandbox = {
  document: { createElement: node, getElementById: (id) => (id === 'sidebar-workflows' ? host : null) },
  workflowIcon: (name) => { const el = node('span'); el.className = 'icon-' + name; return el; },
  workflowPad: (n) => String(n),
  workflowRunList: [],
  workflowDetailId: null,
  refreshWorkflowDetail() {}, loadWorkflowRuns() {}, openWorkflowDetail() {}, closeWorkflowDetail() {},
  activeTabId: 't1',
  tabs: { t1: {} },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', '09-workflow-card.js'), 'utf8'), sandbox);

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exit(1); } }
const chip = (tone) => {
  const counts = find(sandbox.workflowCards.w1.el, 'workflow-card-counts');
  return counts.children.find((c) => c.getAttribute('data-tone') === tone) || null;
};

// Running workflow: three agents, one done, one blocked by a permission rule.
sandbox.__acpWorkflowTask({
  id: 'w1', _tabId: 't1', name: 'review', state: 'running',
  agents: [{ state: 'done' }, { state: 'running', blocked: 2 }, { state: 'running' }],
});
assert(chip('running') && chip('running').textContent === '2', 'running chip counts unfinished agents');
assert(chip('running').getAttribute('data-tooltip') === '2 agents running', 'running chip explains itself');
assert(chip('blocked') && chip('blocked').textContent === '1', 'blocked chip counts agents with a block');
assert(chip('blocked').getAttribute('data-tooltip') === '1 agent hit a permission block', 'blocked chip explains itself');
const stateWord = () => find(sandbox.workflowCards.w1.el, 'workflow-card-state');
assert(stateWord().hidden === true, 'running chip stands in for the running state word');

// No blocks: the blocked chip is absent.
sandbox.__acpWorkflowTask({ id: 'w1', _tabId: 't1', name: 'review', state: 'running', agents: [{ state: 'running' }] });
assert(chip('blocked') === null, 'blocked chip hidden at zero');

// Finished run: nothing is running, but a block stays visible.
sandbox.__acpWorkflowTask({
  id: 'w1', _tabId: 't1', name: 'review', state: 'completed',
  agents: [{ state: 'done', blocked: 1 }, { state: 'done' }],
});
assert(chip('running') === null, 'running chip gone once the run ends');
assert(stateWord().hidden === false && stateWord().textContent === 'completed', 'state word back once the run ends');
assert(chip('blocked') && chip('blocked').textContent === '1', 'blocked chip survives the run end');

console.log('workflow card counts: ok');
