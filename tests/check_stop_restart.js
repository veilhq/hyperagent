// Exercises the Stop -> Restart cue in 09-stop-restart.js against a stubbed DOM and bridge.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function node() {
  const classes = new Set();
  const attrs = {};
  return {
    textContent: 'Stop',
    classList: {
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: (k) => { delete attrs[k]; },
    attr: (k) => attrs[k],
  };
}
const reconnects = [];
const sandbox = {
  tabs: { t1: { state: 'prompting' }, t2: { state: 'prompting' } },
  activeTabId: 't1',
  app: node(),
  cancelBtn: node(),
  pywebview: { api: { reconnect: (tabId) => reconnects.push(tabId) } },
};
sandbox.window = sandbox;
sandbox.__acpStateChange = (data) => { sandbox.tabs[data._tabId].state = data.state; };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', '09-stop-restart.js'), 'utf8'), sandbox);

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exit(1); } }
const change = (tabId, state) => sandbox.__acpStateChange({ _tabId: tabId, state });
const SR = sandbox.StopRestart;
const btn = sandbox.cancelBtn;

// Not stuck: the click falls through to a normal Stop.
assert(SR.handleClick() === false, 'click is a plain Stop when not stuck');

// The agent ignored a Stop: the slot reads Restart and stays visible after the turn settled.
change('t1', 'ready');
sandbox.__acpCancelIgnored({ _tabId: 't1', reason: 'stillWorking' });
assert(btn.textContent === 'Restart', 'button reads Restart');
assert(sandbox.app.classList.contains('agent-stuck'), 'app flagged stuck');
assert(btn.attr('aria-label') === 'Restart agent', 'restart labeled');

// A repeated ready push is not a transition and keeps the cue.
change('t1', 'ready');
assert(btn.textContent === 'Restart', 'same-state push keeps the cue');

// Clicking restarts that tab's agent and returns the slot to Stop.
assert(SR.handleClick() === true, 'click handled as restart');
assert(reconnects.length === 1 && reconnects[0] === 't1', 'reconnect called for the tab');
assert(btn.textContent === 'Stop' && !sandbox.app.classList.contains('agent-stuck'), 'cue cleared on restart');
assert(btn.attr('aria-label') === undefined, 'restart label removed');

// A new turn retires the cue without a restart.
sandbox.__acpCancelIgnored({ _tabId: 't1', reason: 'stillWorking' });
change('t1', 'prompting');
assert(btn.textContent === 'Stop' && !sandbox.tabs.t1.stuck, 'new turn clears the cue');

// No-session case: the tab stays prompting with the cue until something changes.
sandbox.__acpCancelIgnored({ _tabId: 't1', reason: 'noSession' });
change('t1', 'prompting');
assert(sandbox.tabs.t1.stuck === true, 'no-session cue survives a same-state push');
change('t1', 'crashed');
assert(!sandbox.tabs.t1.stuck, 'crash clears the cue');

// Background tab: flagged without touching the active button, shown on switch.
sandbox.__acpCancelIgnored({ _tabId: 't2', reason: 'stillWorking' });
assert(btn.textContent === 'Stop', 'background cue leaves the active button alone');
sandbox.activeTabId = 't2';
sandbox._syncStopRestart();
assert(btn.textContent === 'Restart', 'switching to the stuck tab shows Restart');

console.log('stop restart: ok');
