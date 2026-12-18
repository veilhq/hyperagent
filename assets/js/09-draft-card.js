/* ===== Hyperagent: Artifact draft cards ===== */
// Agents wrap a draft that needs the Operator's approval in a ":::draft Kind | Title" ... ":::" block.
// renderMarkdown cuts those blocks out and renders each as a collapsed card with Deny / Approve; two or
// more form a group with numbered, checkable cards and Deny all / Approve selected / Approve all.
// Every action sends a plain user message.

var DRAFT_OPEN_RE = /^:::draft(?:\s+(.*))?$/;
var DRAFT_CLOSE_RE = /^:::\s*$/;
var DRAFT_FENCE_RE = /^\s*(```|~~~)/;
var DRAFT_ICONS = {
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  expandAll: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  collapseAll: '<path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/>',
  sent: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  denied: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  superseded: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>'
};

function draftIcon(name, className) {
  return '<svg class="draft-icon' + (className ? ' ' + className : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
    ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + DRAFT_ICONS[name] + '</svg>';
}

function draftEsc(text) {
  return String(text == null ? '' : text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Splits raw markdown into text and draft segments. A closer only counts outside a fenced block,
// so a draft body can hold code fences; a draft with no closer yet comes back with closed: false.
function parseDraftBlocks(text) {
  var segments = [];
  var lines = String(text || '').split('\n');
  var buffer = [];
  var draft = null;
  var fence = null;
  function flushText() {
    if (buffer.length) segments.push({ type: 'text', text: buffer.join('\n') });
    buffer = [];
  }
  lines.forEach(function(rawLine) {
    var line = rawLine.replace(/\r$/, '');
    var fenceMatch = DRAFT_FENCE_RE.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1] === fence) fence = null;
    } else if (fenceMatch) {
      fence = fenceMatch[1];
    } else if (!draft && DRAFT_OPEN_RE.test(line)) {
      flushText();
      var head = (DRAFT_OPEN_RE.exec(line)[1] || '').trim();
      // "Kind | Title" or "Kind | Title | meta"; with no pipe the whole header is the title.
      var parts = head.split(' | ');
      draft = {
        type: 'draft',
        kind: parts.length > 1 ? parts[0].trim() : 'Draft',
        title: (parts.length > 2 ? parts.slice(1, -1).join(' | ') : parts[parts.length - 1]).trim(),
        meta: parts.length > 2 ? parts[parts.length - 1].trim() : '',
        lines: [],
        closed: false
      };
      return;
    } else if (draft && DRAFT_CLOSE_RE.test(line)) {
      draft.closed = true;
      draft.body = draft.lines.join('\n').replace(/^\n+|\s+$/g, '');
      segments.push(draft);
      draft = null;
      return;
    }
    if (draft) draft.lines.push(rawLine); else buffer.push(rawLine);
  });
  flushText();
  if (draft) {
    draft.body = draft.lines.join('\n').replace(/^\n+|\s+$/g, '');
    segments.push(draft);
  }
  return segments;
}

function draftCardHtml(draft, number, grouped) {
  var raw;
  try { raw = btoa(unescape(encodeURIComponent(draft.body))); } catch (_e) { raw = ''; }
  var pending = !draft.closed;
  var head = '';
  if (grouped) {
    head += '<input type="checkbox" class="form-check draft-card-check" data-draft-number="' + number + '"' +
      (pending ? ' disabled' : '') + ' aria-label="Select draft ' + number + '" data-testid="draft-card-check">';
  }
  head += '<button type="button" class="draft-card-toggle" aria-expanded="false" data-testid="draft-card-toggle">' +
    (grouped ? '<span class="draft-card-num">' + number + '</span>' : '') +
    '<span class="status-chip status-chip-outlined-muted draft-card-kind">' + draftEsc(draft.kind || 'Draft') + '</span>' +
    '<span class="draft-card-title">' + draftEsc(draft.title || 'Untitled draft') + '</span>' +
    (draft.meta ? '<span class="status-chip status-chip-outlined-muted draft-card-meta">' + draftEsc(draft.meta) + '</span>' : '') +
    (pending ? '<span class="draft-card-state"><span class="glyph-tile draft-card-glyph" aria-hidden="true"></span>drafting</span>' : '') +
    draftIcon('chevron', 'draft-card-chevron') + '</button>';
  if (!pending) {
    head += '<button type="button" class="draft-card-copy" data-code="' + raw + '" aria-label="Copy draft markdown"' +
      ' data-tooltip="Copy draft markdown" data-testid="draft-card-copy">' + draftIcon('copy', 'draft-copy-idle') +
      draftIcon('check', 'draft-copy-done') + '</button>';
  }
  return '<div class="draft-card collapsed' + (pending ? ' draft-card-pending' : '') + '" data-draft-number="' + number +
    '" data-testid="draft-card"><div class="draft-card-header">' + head + '</div>' +
    '<div class="draft-card-body">' + renderMarkdown(draft.body || '') + '</div></div>';
}

function draftActionButton(action, label, primary, disabled) {
  return '<button type="button" class="action-button action-button-' + (primary ? 'primary' : 'ghost') + '" data-draft-action="' + action + '"' +
    (disabled ? ' disabled' : '') + ' data-testid="draft-' + action + '">' + label + '</button>';
}

// A lone draft: the card plus Deny / Approve, sharing the group's lock and reply behavior.
function draftSingleHtml(card, pending) {
  return '<div class="draft-group draft-group-single" data-draft-count="1" data-testid="draft-single"' + (pending ? ' data-pending="true"' : '') + '>' +
    '<div class="draft-group-items">' + card + '</div>' +
    '<div class="draft-group-actions"><span class="draft-group-choice" hidden></span>' +
    draftActionButton('deny', 'Deny', false, pending) + draftActionButton('approve', 'Approve', true, pending) + '</div></div>';
}

function draftGroupHtml(parts, total, pendingCount) {
  var count = window.HvUtils && HvUtils.pad2 ? HvUtils.pad2(total) : String(total);
  var waiting = pendingCount > 0;
  return '<div class="draft-group" data-draft-count="' + total + '" data-testid="draft-group"' + (waiting ? ' data-pending="true"' : '') + '>' +
    '<div class="draft-group-header"><span class="draft-group-count">' + count + ' drafts</span>' +
    (waiting ? '<span class="draft-group-pending">' + pendingCount + ' in progress</span>' : '') +
    '<span class="draft-group-grow"></span>' +
    '<button type="button" class="draft-group-tool" data-draft-expand="open" aria-label="Expand all" data-tooltip="Expand all"' +
    ' data-testid="draft-group-expand">' + draftIcon('expandAll') + '</button>' +
    '<button type="button" class="draft-group-tool" data-draft-expand="close" aria-label="Collapse all" data-tooltip="Collapse all"' +
    ' data-testid="draft-group-collapse">' + draftIcon('collapseAll') + '</button></div>' +
    '<div class="draft-group-items">' + parts.join('') + '</div>' +
    '<div class="draft-group-actions"><span class="draft-group-choice" hidden></span>' +
    '<button type="button" class="action-button action-button-ghost" data-draft-action="deny"' + (waiting ? ' disabled' : '') +
    ' data-testid="draft-group-deny-all">Deny all</button>' +
    '<button type="button" class="action-button action-button-ghost" data-draft-action="selected" disabled' +
    ' data-testid="draft-group-approve-selected">Approve selected</button>' +
    '<button type="button" class="action-button action-button-primary" data-draft-action="all"' + (waiting ? ' disabled' : '') +
    ' data-testid="draft-group-approve-all">Approve all</button></div></div>';
}

// Cuts draft blocks out of raw markdown: returns the text with one placeholder line per card or
// group and the HTML to restore into each placeholder. Called by renderMarkdown before it escapes.
function renderDraftBlocks(text) {
  var segments = parseDraftBlocks(text);
  var draftAt = [];
  segments.forEach(function(seg, i) { if (seg.type === 'draft') draftAt.push(i); });
  if (!draftAt.length) return { text: text, html: [] };
  var html = [];
  function placeholder(markup) {
    html.push(markup);
    return '\n\n\x00DRAFT' + (html.length - 1) + '\x00\n\n';
  }
  var out = '';
  if (draftAt.length === 1) {
    segments.forEach(function(seg) {
      out += seg.type === 'draft' ? placeholder(draftSingleHtml(draftCardHtml(seg, 1, false), !seg.closed)) : seg.text + '\n';
    });
    return { text: out, html: html };
  }
  var first = draftAt[0];
  var last = draftAt[draftAt.length - 1];
  var parts = [];
  var number = 0;
  var pending = 0;
  for (var i = 0; i < segments.length; i++) {
    var seg = segments[i];
    if (i < first || i > last) { out += seg.type === 'text' ? seg.text + '\n' : ''; continue; }
    if (seg.type === 'draft') {
      number += 1;
      if (!seg.closed) pending += 1;
      parts.push(draftCardHtml(seg, number, true));
    } else if (seg.text.trim()) {
      parts.push('<div class="draft-group-note">' + renderMarkdown(seg.text) + '</div>');
    }
    if (i === last) out += placeholder(draftGroupHtml(parts, number, pending));
  }
  return { text: out, html: html };
}

// Reply text for an approval action; numbers are the 1-based draft numbers shown on the cards.
function draftReplyText(action, total, picked) {
  if (action === 'approve') return 'Approve the draft.';
  if (action === 'deny') return total === 1 ? 'Deny the draft.' : 'Deny all ' + total + ' drafts.';
  if (action === 'all' || picked.length === total) return 'Approve all ' + total + ' drafts.';
  return 'Approve draft' + (picked.length === 1 ? ' ' : 's ') + picked.join(', ') + '; hold the rest.';
}

// Sends a reply as a normal user message: queued while the tab is mid-turn, sent when ready.
function sendDraftReply(text) {
  if (state === 'prompting' && window.PromptQueue) {
    window.PromptQueue.enqueue(text, []);
    return true;
  }
  if (state !== 'ready' || _loadingHistory || !window.pywebview || !pywebview.api) return false;
  appendUser(text, []);
  window._lastUserPrompt = text;
  pywebview.api.send_prompt(text, null);
  return true;
}

function draftGroupLock(group, kind, text) {
  group.setAttribute('data-locked', kind);
  group.querySelectorAll('[data-draft-action], .draft-card-check').forEach(function(el) { el.disabled = true; });
  var choice = group.querySelector('.draft-group-choice');
  choice.innerHTML = draftIcon(kind) + '<span>' + draftEsc(text) + '</span>';
  choice.setAttribute('data-tone', kind);
  choice.hidden = false;
}

function draftGroupSyncSelection(group) {
  if (group.hasAttribute('data-locked')) return;
  var btn = group.querySelector('[data-draft-action="selected"]');
  if (!btn) return;
  var checked = group.querySelectorAll('.draft-card-check:checked').length;
  btn.disabled = !checked || group.getAttribute('data-pending') === 'true';
}

// Locks groups that are no longer the latest: a later user message answered them, or later drafts replaced them.
function syncDraftGroups(container) {
  if (!container) return;
  var groups = container.querySelectorAll('.draft-group');
  groups.forEach(function(group, index) {
    if (group.hasAttribute('data-locked')) return;
    var msg = group.closest('.msg-agent') || group;
    for (var node = msg.nextElementSibling; node; node = node.nextElementSibling) {
      if (node.classList.contains('msg-user')) {
        var body = node.querySelector('.msg-body');
        var said = body ? body.textContent.trim() : '';
        if (/^Approve (all|drafts?|the draft)\b/.test(said)) draftGroupLock(group, 'sent', said);
        else if (/^Deny (all|the draft)\b/.test(said)) draftGroupLock(group, 'denied', said);
        else draftGroupLock(group, 'superseded', 'Answered in a later message');
        return;
      }
    }
    if (index < groups.length - 1) draftGroupLock(group, 'superseded', 'Replaced by later drafts');
  });
}

// Open and checked cards of a message, so a streaming re-render can put them back.
function captureDraftState(root) {
  if (!root || !root.querySelector('.draft-card')) return null;
  var saved = { open: {}, checked: {} };
  root.querySelectorAll('.draft-card').forEach(function(card) {
    if (!card.classList.contains('collapsed')) saved.open[card.getAttribute('data-draft-number')] = true;
  });
  root.querySelectorAll('.draft-card-check:checked').forEach(function(box) { saved.checked[box.getAttribute('data-draft-number')] = true; });
  return saved;
}

// Restores captured state, wires fold behavior onto new cards, and refreshes the group controls.
function wireDraftCards(root, saved) {
  if (!root || !root.querySelector('.draft-card')) return;
  root.querySelectorAll('.draft-card').forEach(function(card) {
    var number = card.getAttribute('data-draft-number');
    if (saved && saved.open[number]) card.classList.remove('collapsed');
    var box = card.querySelector('.draft-card-check');
    if (box && saved && saved.checked[number] && !box.disabled) box.checked = true;
    var toggle = card.querySelector('.draft-card-toggle');
    if (!toggle || toggle.hasAttribute('data-wired') || !window.HvCollapsible) return;
    toggle.setAttribute('data-wired', 'true');
    card._draftFold = window.HvCollapsible.register({ header: toggle, panel: card, collapsed: card.classList.contains('collapsed') });
  });
  root.querySelectorAll('.draft-group').forEach(draftGroupSyncSelection);
  syncDraftGroups(root.closest('.tab-messages, #messages') || root.parentNode);
}

document.addEventListener('click', function(e) {
  var tool = e.target.closest && e.target.closest('.draft-group [data-draft-expand]');
  if (tool) {
    var open = tool.getAttribute('data-draft-expand') === 'open';
    tool.closest('.draft-group').querySelectorAll('.draft-card').forEach(function(card) {
      if (card._draftFold) { if (open) card._draftFold.expand(); else card._draftFold.collapse(); }
    });
    return;
  }
  var btn = e.target.closest && e.target.closest('.draft-group [data-draft-action]');
  if (!btn || btn.disabled) return;
  var group = btn.closest('.draft-group');
  var total = parseInt(group.getAttribute('data-draft-count'), 10) || 0;
  var picked = [];
  group.querySelectorAll('.draft-card-check:checked').forEach(function(box) { picked.push(parseInt(box.getAttribute('data-draft-number'), 10)); });
  var action = btn.getAttribute('data-draft-action');
  var text = draftReplyText(action, total, picked);
  if (sendDraftReply(text)) draftGroupLock(group, action === 'deny' ? 'denied' : 'sent', text);
});

document.addEventListener('change', function(e) {
  if (!e.target.classList || !e.target.classList.contains('draft-card-check')) return;
  draftGroupSyncSelection(e.target.closest('.draft-group'));
});

window.DraftCards = {
  parse: parseDraftBlocks, render: renderDraftBlocks, capture: captureDraftState, wire: wireDraftCards,
  sync: syncDraftGroups, replyText: draftReplyText
};
