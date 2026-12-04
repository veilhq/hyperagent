// Exercises the prompt queue in 09-prompt-queue.js against a stubbed DOM and bridge.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function node() {
  const classes = new Set();
  return {
    hidden: false, children: [], className: '', textContent: '', title: '',
    classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
    setAttribute() {}, addEventListener() {}, appendChild(c) { this.children.push(c); },
    querySelector() { return this.meta || null; },
    set innerHTML(v) { this.children = []; }, get innerHTML() { return ''; },
  };
}
let steerReply = { outcome: 'injected' };
const steered = [];
const strip = node();
const sent = [];
const cancels = [];
const timers = [];
const sandbox = {
  console,
  document: {
    getElementById: (id) => (id === 'prompt-queue' ? strip : null),
    createElement: node, createTextNode: (t) => ({ textContent: t }),
  },
  tabs: { t1: { state: 'prompting' }, t2: { state: 'prompting' } },
  activeTabId: 't1',
  pendingAttachments: [],
  appended: [],
  appendUser(text) {
    sandbox.appended.push(text);
    const el = node();
    el.meta = node();
    sandbox.msgs.lastElementChild = el;
  },
  msgs: { lastElementChild: null },
  currentMsgEl: null, currentMsgText: '', currentToolRow: null,
  flushStream() {}, resetThoughtStream() {},
  Promise,
  _withTabContext(id, fn) { fn(); },
  _rawBase64: (d) => d,
  pywebview: { api: {
    send_prompt: (text, images, tabId) => sent.push([text, tabId]),
    cancel: (reason, tabId) => cancels.push([reason, tabId]),
    steer_prompt: (text, images, tabId) => { steered.push([text, tabId]); return Promise.resolve(steerReply); },
  } },
  setTimeout: (fn) => fn(),
  setInterval: (fn) => { timers.push(fn); return timers.length; },
  clearInterval: () => {},
};
sandbox.window = sandbox;
sandbox.__acpStateChange = (data) => { sandbox.tabs[data._tabId].state = data.state; };
const flush = () => new Promise((resolve) => setImmediate(resolve));
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', '09-prompt-queue.js'), 'utf8'), sandbox);

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exit(1); } }
const Q = sandbox.PromptQueue;
const change = (tabId, state) => sandbox.__acpStateChange({ _tabId: tabId, state });

// Two queued messages: the turn end sends the first only, the next turn end sends the second.
Q.enqueue('one', []);
Q.enqueue('two', []);
assert(strip.hidden === false && strip.children.length === 2, 'strip shows two rows');
change('t1', 'ready');
assert(sent.length === 1 && sent[0][0] === 'one' && sent[0][1] === 't1', 'first message sent on turn end');
change('t1', 'prompting');
change('t1', 'ready');
assert(sent.length === 2 && sent[1][0] === 'two', 'second message sent on next turn end');
assert(strip.hidden === true, 'strip hidden when empty');

// A Stop holds the queue: the turn end sends nothing.
change('t1', 'prompting');
Q.enqueue('held', []);
Q.hold();
change('t1', 'ready');
assert(sent.length === 2, 'held queue does not send after Stop');
assert(sandbox.tabs.t1.queue.length === 1, 'held message stays queued');

// Ctrl+Enter interrupt: cancels with the tab id and sends once ready, without flushing the queue.
change('t1', 'prompting');
Q.interruptAndSend('now', []);
assert(cancels.length === 1 && cancels[0][0] === 'interrupt' && cancels[0][1] === 't1', 'interrupt cancels the tab');
change('t1', 'ready');
timers[timers.length - 1]();
assert(sent.length === 3 && sent[2][0] === 'now', 'interrupt message sent after cancel');
assert(sandbox.tabs.t1.queue.length === 1 && sandbox.tabs.t1.queue[0].text === 'held', 'queue untouched by interrupt');

// Background tab: its own queue flushes to its own agent.
sandbox.activeTabId = 't1';
sandbox.tabs.t2.queue = [{ text: 'bg', attachments: [] }];
change('t2', 'ready');
assert(sent[sent.length - 1][0] === 'bg' && sent[sent.length - 1][1] === 't2', 'background tab flushes to itself');

(async () => {
  // Steering: an agent without the capability gets the message queued instead.
  sandbox.tabs.t1.queue = [];
  change('t1', 'prompting');
  Q.steer('no-cap', []);
  await flush();
  assert(steered.length === 0 && sandbox.tabs.t1.queue[0].text === 'no-cap', 'no steering capability queues');

  // With the capability, the message is injected and marked steered in the transcript.
  sandbox.tabs.t1.queue = [];
  sandbox.__acpStateChange({ _tabId: 't1', state: 'prompting', steering: true });
  const sentBefore = sent.length;
  Q.steer('mid-turn', []);
  await flush();
  assert(steered.length === 1 && steered[0][0] === 'mid-turn' && steered[0][1] === 't1', 'steer goes to the tab');
  assert(sent.length === sentBefore, 'steer does not start a new prompt');
  assert(sandbox.appended[sandbox.appended.length - 1] === 'mid-turn', 'steered message shown');
  assert(sandbox.msgs.lastElementChild.classList.contains('msg-steered'), 'steered message is marked');
  assert(sandbox.tabs.t1.queue.length === 0, 'injected message is not queued');

  // The turn ended before the steer landed: it waits at the front of the queue for the turn end.
  steerReply = { outcome: 'promptRequired' };
  sandbox.tabs.t1.queue = [{ text: 'later', attachments: [] }];
  Q.steer('too-late', []);
  await flush();
  assert(sandbox.tabs.t1.queue[0].text === 'too-late', 'promptRequired goes to the front of the queue');
  change('t1', 'ready');
  assert(sent[sent.length - 1][0] === 'too-late', 'promptRequired message sends at the turn end');

  console.log('prompt queue: ok');
})().catch((e) => { console.error('FAIL: ' + e.stack); process.exit(1); });
