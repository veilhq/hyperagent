// Checks draft block parsing, card and group rendering through renderMarkdown, and approval reply text (09-draft-card.js).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = {
  document: { addEventListener() {} },
  HvUtils: { pad2: (n) => (n < 10 ? '0' : '') + n },
  btoa, atob, unescape, escape,
};
sandbox.window = sandbox;
vm.createContext(sandbox);
const js = (name) => fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', name), 'utf8');
vm.runInContext(js('01-markdown.js'), sandbox);
vm.runInContext(js('09-draft-card.js'), sandbox);
const { DraftCards, renderMarkdown } = sandbox;

function assert(cond, msg) { if (!cond) { console.error('FAIL: ' + msg); process.exit(1); } }
const count = (html, needle) => html.split(needle).length - 1;
const decode = (b64) => decodeURIComponent(escape(atob(b64)));

// Parsing: kind and title, a fenced ":::" inside the body, and an unclosed block.
let segs = DraftCards.parse('Intro\n:::draft Bug | Login fails\nBody\n```\n:::\n```\nmore\n:::\nOutro');
let drafts = segs.filter((s) => s.type === 'draft');
assert(drafts.length === 1, 'one draft parsed: ' + JSON.stringify(segs));
assert(drafts[0].kind === 'Bug' && drafts[0].title === 'Login fails', 'kind and title split at the pipe');
assert(drafts[0].closed && drafts[0].body === 'Body\n```\n:::\n```\nmore', 'fenced closer stays in the body: ' + JSON.stringify(drafts[0].body));
assert(segs[segs.length - 1].text === 'Outro', 'text after the draft kept');

segs = DraftCards.parse(':::draft ADO Bug | Export | import fails | 3 pts\n:::');
assert(segs[0].kind === 'ADO Bug' && segs[0].title === 'Export | import fails' && segs[0].meta === '3 pts', 'optional third segment is meta: ' + JSON.stringify(segs[0]));
assert(renderMarkdown(':::draft Bug | One | 1 pt\n:::').indexOf('draft-card-meta">1 pt<') > -1, 'meta renders as a chip');
assert(DraftCards.parse(':::draft Bug | Two\n:::')[0].meta === '', 'no meta without a third segment');

segs = DraftCards.parse(':::draft Just a title\nhalf');
assert(segs[0].kind === 'Draft' && segs[0].title === 'Just a title' && segs[0].closed === false, 'no pipe and unclosed');

segs = DraftCards.parse('```\n:::draft Bug | Not a draft\n:::\n```');
assert(segs.every((s) => s.type === 'text'), 'draft syntax inside a code fence is ignored');

// Single draft: one collapsed card, no group, body rendered as markdown, copy carries the raw body.
let html = renderMarkdown('Here it is.\n\n:::draft Story | Add **export**\n## Heading\n- item\n:::\n\nDone.');
assert(count(html, 'class="draft-card collapsed"') === 1, 'one collapsed card');
assert(count(html, 'data-testid="draft-single"') === 1 && html.indexOf('data-testid="draft-group"') === -1, 'single draft wraps without a group header');
assert(html.indexOf('draft-group-header') === -1, 'single draft has no group header');
assert(/data-draft-action="deny"(?![^>]*disabled)/.test(html) && /data-draft-action="approve"(?![^>]*disabled)/.test(html), 'single draft has enabled Deny and Approve');
assert(html.indexOf('data-draft-action="selected"') === -1, 'single draft has no Approve selected');
assert(html.indexOf('<h2>Heading</h2>') > -1 && html.indexOf('<li>item</li>') > -1, 'body rendered as markdown');
assert(html.indexOf('Add **export**') > -1, 'title is plain text');
assert(html.indexOf('<p>Here it is.</p>') > -1 && html.indexOf('<p>Done.</p>') > -1, 'surrounding prose kept');
const raw = /class="draft-card-copy" data-code="([^"]*)"/.exec(html);
assert(raw && decode(raw[1]) === '## Heading\n- item', 'copy holds the raw markdown body');
assert(html.indexOf('draft-card-check') === -1, 'no checkbox on a single draft');

// Escaping: kind, title and body cannot inject markup.
html = renderMarkdown(':::draft <b>x</b> | <img src=x>\n<script>\n:::');
assert(html.indexOf('<img') === -1 && html.indexOf('<script>') === -1 && html.indexOf('<b>') === -1, 'header and body escaped');

// Group: numbered, checkable cards with prose between them kept inside the group.
html = renderMarkdown('Lead.\n\n:::draft Bug | One\na\n:::\n\nBetween.\n\n:::draft Bug | Two\nb\n:::\n:::draft Bug | Three\nc\n:::\n\nTail.');
assert(count(html, 'data-testid="draft-group"') === 1, 'one group');
assert(count(html, 'data-testid="draft-card"') === 3, 'three cards');
assert(html.indexOf('03 drafts') > -1, 'zero-padded count');
assert(count(html, 'class="form-check draft-card-check"') === 3, 'a checkbox per card');
assert(/data-draft-number="1"[\s\S]*data-draft-number="2"[\s\S]*data-draft-number="3"/.test(html), 'numbered in order');
assert(html.indexOf('draft-group-note') > -1 && html.indexOf('Between.') > -1, 'prose between drafts stays in the group');
assert(html.indexOf('<p>Lead.</p>') < html.indexOf('draft-group') && html.lastIndexOf('<p>Tail.</p>') > html.indexOf('draft-group-actions'), 'prose outside stays outside');
assert(/data-draft-action="all"(?![^>]*disabled)/.test(html), 'Approve all enabled when every draft is closed');
assert(/data-draft-action="deny"(?![^>]*disabled)/.test(html), 'Deny all enabled when every draft is closed');

// Streaming: an unclosed last draft renders as pending and holds the approve buttons.
html = renderMarkdown(':::draft Bug | One\na\n:::\n:::draft Bug | Two\npartial');
assert(count(html, 'draft-card-pending') === 1, 'unclosed draft is pending');
assert(html.indexOf('drafting') > -1, 'pending card says drafting');
assert(/data-draft-action="all"[^>]*disabled/.test(html), 'Approve all waits for pending drafts');
assert(/data-draft-action="deny"[^>]*disabled/.test(html), 'Deny all waits for pending drafts');
assert(count(html, 'class="draft-card-copy"') === 1, 'pending card has no copy button');
html = renderMarkdown(':::draft Bug | Solo\npartial');
assert(/data-draft-action="approve"[^>]*disabled/.test(html) && /data-draft-action="deny"[^>]*disabled/.test(html), 'single pending draft holds its buttons');

// Code fences inside a draft body still render as code blocks.
html = renderMarkdown(':::draft Bug | Repro\n```python\nprint(1)\n```\n:::');
assert(html.indexOf('class="code-block"') > -1 && html.indexOf('print(1)') > -1, 'fenced code inside a draft renders');

// Replacement patterns in a body survive restoration.
html = renderMarkdown(':::draft Note | Money\nCosts $& and $1\n:::');
assert(html.indexOf('Costs $&amp; and $1') > -1, 'dollar patterns kept literally');

// Reply text.
assert(DraftCards.replyText('all', 10, []) === 'Approve all 10 drafts.', 'approve all text');
assert(DraftCards.replyText('selected', 5, [1, 3, 4]) === 'Approve drafts 1, 3, 4; hold the rest.', 'approve selected text');
assert(DraftCards.replyText('selected', 5, [2]) === 'Approve draft 2; hold the rest.', 'single selected text');
assert(DraftCards.replyText('selected', 2, [1, 2]) === 'Approve all 2 drafts.', 'every box checked reads as approve all');
assert(DraftCards.replyText('deny', 4, [1]) === 'Deny all 4 drafts.', 'deny all text ignores checks');
assert(DraftCards.replyText('approve', 1, []) === 'Approve the draft.', 'single approve text');
assert(DraftCards.replyText('deny', 1, []) === 'Deny the draft.', 'single deny text');

// No drafts: renderMarkdown output unchanged in shape.
assert(renderMarkdown('plain **text**') === '<p>plain <strong>text</strong></p>', 'plain markdown untouched');

console.log('draft cards: ok');
