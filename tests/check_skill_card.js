// Exercises the transcript skill card builder in 02-handlers.js against a small stubbed DOM.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', '02-handlers.js'), 'utf8');
function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exit(1); } }

const start = src.indexOf('var SKILL_CARD_ICON');
const end = src.indexOf('window.__acpSkillActivation');
assert(start > -1 && end > start, 'skill card builder sits before the activation handler');

function node(tag) {
  const attrs = {};
  return {
    tagName: tag, className: '', children: [], innerHTML: '', textContent: '',
    setAttribute: (k, v) => { attrs[k] = v; },
    getAttribute: (k) => attrs[k],
    appendChild(c) { this.children.push(c); return c; },
  };
}
const sandbox = { document: { createElement: node } };
vm.createContext(sandbox);
vm.runInContext(src.slice(start, end), sandbox);

// Full card: glyph, name, untruncated description.
const desc = 'Read before writing or modifying source code in any repo in this workspace. Covers ASCII-only punctuation.';
const card = sandbox.skillCardEl('code-changes', desc);
assert(card.className === 'skill-card', 'card class');
assert(card.getAttribute('data-testid') === 'skill-card', 'card test id');
assert(card.innerHTML.indexOf('class="skill-card-icon"') > -1, 'card carries the Lucide glyph');
assert(card.innerHTML.indexOf('stroke-width="2"') > -1, 'glyph drawn at stroke 2');
const text = card.children[0];
assert(text.className === 'skill-card-text', 'text column');
assert(text.children[0].className === 'skill-card-name' && text.children[0].textContent === 'code-changes', 'name');
assert(text.children[1].className === 'skill-card-desc' && text.children[1].textContent === desc, 'full description');

// Markup in the name is set as text, never parsed.
const risky = sandbox.skillCardEl('<img src=x>', '');
assert(risky.children[0].children[0].textContent === '<img src=x>', 'name is text');
assert(risky.children[0].children.length === 1, 'no description element when empty');

// Live and replay paths both use the shared builder; the old diamond markup is gone.
assert((src.match(/skillCardEl\(/g) || []).length === 3, 'builder defined once and called by live and replay');
assert(src.indexOf('&#9670;') === -1, 'diamond glyph removed');

console.log('skill card: ok');
