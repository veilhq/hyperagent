/* ===== Hyperagent: Multi-Tab Architecture ===== */

// --- Tab state ---
var tabs = {};           // {tabId: {el, msgsEl, title, sessionId, state, unread, renderState}}
var activeTabId = null;
var sidebarTabList = null;

// --- Per-tab render state ---
// These are the globals from 02-handlers.js that need isolation per tab.
// We save/restore them when switching context for rendering.

function _newRenderState() {
  return {
    currentMsgEl: null,
    currentMsgText: '',
    streamBuffer: '',
    streamDraining: false,
    toolCards: {},
    currentToolRow: null,
    toolNameMap: {},
    sessionTitle: '',
    firstPrompt: '',
    activeSkills: {},
    // Task panel state (per-tab)
    taskList: [],
    taskDescription: '',
    taskPanelVisible: false,
    taskPanelCollapsed: false,
    // History loading state (per-tab)
    _loadingHistory: false,
    // Thought stream state (per-tab) - reasoning-model agent_thought_chunk
    // stream. Kept per-tab so concurrent sessions don't share the same
    // <pre> element or char count.
    currentThoughtEl: null,
    currentThoughtBodyEl: null,
    currentThoughtCountEl: null,
    thoughtCharCount: 0,
    thoughtIdleTimer: null,
    // Status-bar metrics (per-tab) - session credits/tokens/turns and the
    // context-usage percentage. These were plain globals in 00-core.js
    // shared across every tab; isolating them here (plus the resync in
    // switchTab()) stops one tab's turn from updating the badge bar while
    // a different tab is active.
    sessionCredits: 0,
    sessionTokensIn: 0,
    sessionTokensOut: 0,
    sessionTurns: 0,
    ctxPercentage: null,
    // Command view turn (per-tab): the slash command whose reply is held for its full-page view
    commandTurn: null
  };
}

function _saveRenderState(tabId) {
  if (!tabs[tabId]) return;
  tabs[tabId].renderState = {
    currentMsgEl: currentMsgEl,
    currentMsgText: currentMsgText,
    streamBuffer: streamBuffer,
    streamDraining: streamDraining,
    toolCards: toolCards,
    currentToolRow: currentToolRow,
    toolNameMap: toolNameMap,
    sessionTitle: sessionTitle,
    firstPrompt: firstPrompt,
    activeSkills: activeSkills,
    // Task panel state
    taskList: taskList,
    taskDescription: taskDescription,
    taskPanelVisible: taskPanel ? taskPanel.classList.contains('visible') : false,
    taskPanelCollapsed: taskPanel ? taskPanel.classList.contains('collapsed') : false,
    // History loading state
    _loadingHistory: _loadingHistory,
    // Thought stream state
    currentThoughtEl: currentThoughtEl,
    currentThoughtBodyEl: currentThoughtBodyEl,
    currentThoughtCountEl: currentThoughtCountEl,
    thoughtCharCount: thoughtCharCount,
    thoughtIdleTimer: thoughtIdleTimer,
    // Status-bar metrics
    sessionCredits: sessionCredits,
    sessionTokensIn: sessionTokensIn,
    sessionTokensOut: sessionTokensOut,
    sessionTurns: sessionTurns,
    ctxPercentage: ctxPercentage,
    commandTurn: commandTurn
  };
}

function _loadRenderState(tabId) {
  var rs = tabs[tabId] && tabs[tabId].renderState;
  if (!rs) rs = _newRenderState();
  currentMsgEl = rs.currentMsgEl;
  currentMsgText = rs.currentMsgText;
  streamBuffer = rs.streamBuffer;
  streamDraining = rs.streamDraining;
  toolCards = rs.toolCards;
  currentToolRow = rs.currentToolRow;
  toolNameMap = rs.toolNameMap;
  sessionTitle = rs.sessionTitle;
  firstPrompt = rs.firstPrompt;
  activeSkills = rs.activeSkills;
  // Restore task data globals
  taskList = rs.taskList;
  taskDescription = rs.taskDescription;
  // Restore history loading state
  _loadingHistory = rs._loadingHistory;
  // Restore thought stream globals
  currentThoughtEl = rs.currentThoughtEl;
  currentThoughtBodyEl = rs.currentThoughtBodyEl;
  currentThoughtCountEl = rs.currentThoughtCountEl;
  thoughtCharCount = rs.thoughtCharCount;
  thoughtIdleTimer = rs.thoughtIdleTimer;
  // Restore status-bar metrics
  sessionCredits = rs.sessionCredits;
  sessionTokensIn = rs.sessionTokensIn;
  sessionTokensOut = rs.sessionTokensOut;
  sessionTurns = rs.sessionTurns;
  ctxPercentage = rs.ctxPercentage;
  commandTurn = rs.commandTurn || null;
}

// Push the currently-loaded tab's status metrics (session credits/tokens/
// turns + context meter) into the shared badge-bar DOM. Must be called
// after _loadRenderState() so the globals it reads are already the target
// tab's values. Mirrors _syncSkillsToActiveTab()'s role for skills.
function _syncStatusMetricsToActiveTab() {
  if (typeof updateStatusCenter === 'function') updateStatusCenter();
  if (ctxPercentage == null) {
    if (typeof clearCtxMeter === 'function') clearCtxMeter();
  } else if (typeof updateCtxMeter === 'function') {
    updateCtxMeter(ctxPercentage);
  }
}

// Update task panel DOM to reflect the active tab's task state.
// Called only on switchTab - NOT during background context swaps.
function _syncTaskPanelToActiveTab() {
  var rs = tabs[activeTabId] && tabs[activeTabId].renderState;
  if (!rs) rs = _newRenderState();
  if (taskPanel) {
    if (rs.taskPanelVisible && rs.taskList.length) {
      taskPanel.classList.add('visible');
      taskPanel.classList.toggle('collapsed', rs.taskPanelCollapsed);
      renderTasks();
    } else {
      taskPanel.classList.remove('visible');
    }
  }
}

// Execute a function with a specific tab's render context active,
// then restore the previous context. Used for background tab rendering.
// Tab whose transcript is being drawn while a background tab renders; null otherwise.
var renderTabId = null;

function _withTabContext(tabId, fn) {
  var prevTab = activeTabId;
  var prevMsgs = msgs;
  var prevState = state;
  // Save current active tab's render state
  if (prevTab && tabs[prevTab]) _saveRenderState(prevTab);
  // Load target tab's state
  _loadRenderState(tabId);
  msgs = tabs[tabId].msgsEl;
  state = tabs[tabId].state || 'ready';
  // Execute
  var prevRenderTab = renderTabId;
  renderTabId = tabId;
  try { fn(); } finally { renderTabId = prevRenderTab; }
  // Save target tab's state back
  _saveRenderState(tabId);
  // Restore previous active tab's state
  if (prevTab && tabs[prevTab]) _loadRenderState(prevTab);
  msgs = prevMsgs;
  state = prevState;
}

// --- Initialize sidebar tab section ---
(function initTabSection() {
  sidebarTabList = document.getElementById('sidebar-tab-list');
  var addBtn = document.getElementById('sidebar-tab-add');
  if (addBtn) addBtn.addEventListener('click', createTab);
  // Keyboard nav + roving tabindex + ARIA via the shared HvTabs primitive.
  // The chat-session tab model stays here; HvTabs only routes arrow-key
  // selection back into switchTab via the tab element's data-tab-id.
  if (window.HvTabs && sidebarTabList) {
    window.HvTabs.register({
      tablist: sidebarTabList,
      tabSelector: '.sidebar-tab-item',
      onSelect: function (tabEl) {
        var id = tabEl.getAttribute('data-tab-id');
        if (id && id !== activeTabId) switchTab(id);
      }
    });
  }
})();

// --- Sidebar toggle badge ---
// Counts background tabs that need the Operator (open question) or finished unseen;
// takes the warning tone while any tab needs input.
function _updateTabBadge() {
  var count = 0;
  var needsInput = false;
  var ids = Object.keys(tabs);
  for (var i = 0; i < ids.length; i++) {
    var t = tabs[ids[i]];
    if (!t || !t.el || ids[i] === activeTabId) continue;
    var waiting = t.el.classList.contains('needs-input');
    if (waiting) needsInput = true;
    if (waiting || t.el.classList.contains('done')) count++;
  }
  var badge = document.getElementById('sidebar-toggle-badge');
  if (!badge) return;
  badge.classList.toggle('needs-input', needsInput);
  if (count > 0) {
    badge.textContent = String(count);
    badge.classList.add('visible');
  } else {
    badge.classList.remove('visible');
  }
}

// Marks or clears a tab's open-question state; called by the question card module.
function _setTabNeedsInput(tabId, on) {
  var tab = tabs[tabId];
  if (!tab || !tab.el) return;
  tab.el.classList.toggle('needs-input', !!on);
  _updateTabBadge();
}
window._setTabNeedsInput = _setTabNeedsInput;

// --- Tab management ---

// Opens a tab run by the default agent, or by the named custom agent.
function createTab(agent) {
  if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.create_tab) return;
  agent = typeof agent === 'string' && agent ? agent : null;

  // Reuse rule: only one live welcome per agent at a time. If a tab run by the
  // same agent is still promptless, switch to it instead of spawning another.
  var tabIds = Object.keys(tabs);
  for (var i = 0; i < tabIds.length; i++) {
    var t = tabs[tabIds[i]];
    if (t && (t.agent || null) === agent && t.msgsEl && t.msgsEl.querySelector('.welcome')) {
      switchTab(tabIds[i]);
      return;
    }
  }

  pywebview.api.create_tab(agent).then(function(tabId) {
    if (!tabId) return; // limit reached or agent unavailable, error pushed from backend
    _addTabToUI(tabId, agent || 'New Chat');
    tabs[tabId].agent = agent;
    switchTab(tabId);
  });
}

function _addTabToUI(tabId, title, sessionId) {
  // Create per-tab messages container
  var msgsContainer = document.createElement('div');
  msgsContainer.className = 'tab-messages';
  msgsContainer.id = 'messages-' + tabId;
  msgsContainer.style.display = 'none';
  // Insert into main-layout
  var mainLayout = document.querySelector('.main-layout');
  mainLayout.appendChild(msgsContainer);

  // Create sidebar tab item - 3-column grid: [chip] [title] [close]
  var tabEl = document.createElement('div');
  tabEl.className = 'nav-tab sidebar-tab-item';
  tabEl.setAttribute('data-tab-id', tabId);
  tabEl.innerHTML = '<span class="glyph-tile" aria-hidden="true"></span>'
    + '<span class="sidebar-tab-item-title">' + _escTabHtml(title || 'New Chat') + '</span>'
    + '<button class="sidebar-tab-item-close" data-tooltip="Close tab" aria-label="Close tab">&times;</button>';

  tabEl.querySelector('.sidebar-tab-item-title').addEventListener('click', function() {
    switchTab(tabId);
  });
  tabEl.querySelector('.sidebar-tab-item-close').addEventListener('click', function(e) {
    e.stopPropagation();
    closeTab(tabId);
  });

  sidebarTabList.appendChild(tabEl);

  tabs[tabId] = {
    el: tabEl,
    msgsEl: msgsContainer,
    title: title || 'New Chat',
    sessionId: sessionId || null,
    state: 'starting',
    unread: false,
    renderState: _newRenderState()
  };

  _updateTabBadge();
  _makeTabTitleEditable(tabEl, tabId);
  // Show welcome in new tab (skip if loading an existing session)
  if (!sessionId) _showWelcomeInTab(msgsContainer);
}

function switchTab(tabId) {
  if (!tabs[tabId]) return;
  if (activeTabId === tabId) return;

  // Save current tab's render state before switching
  if (activeTabId && tabs[activeTabId]) {
    _saveRenderState(activeTabId);
    tabs[activeTabId].msgsEl.style.display = 'none';
    tabs[activeTabId].el.classList.remove('active');
  }

  activeTabId = tabId;
  tabs[tabId].msgsEl.style.display = '';
  tabs[tabId].el.classList.remove('unread');
  tabs[tabId].el.classList.remove('done');
  tabs[tabId].el.classList.add('active');
  tabs[tabId].unread = false;
  _updateTabBadge();

  // Load the new tab's render state
  _loadRenderState(tabId);

  // Redraw the shared skills chip from this tab's own activeSkills map -
  // drops the previous tab's skills and surfaces any that activated while
  // this tab was in the background.
  if (window._syncSkillsToActiveTab) window._syncSkillsToActiveTab();

  // Push this tab's own session credits/tokens/turns and context-usage
  // percentage into the shared badge bar - otherwise the bar keeps
  // showing whichever tab last finished a turn instead of the active tab.
  _syncStatusMetricsToActiveTab();

  // Sync task panel DOM to the new active tab's task state
  _syncTaskPanelToActiveTab();
  if (window._syncWorkflowCards) window._syncWorkflowCards();
  if (window._syncQuestionCards) window._syncQuestionCards();
  if (window._syncPromptQueue) window._syncPromptQueue();
  if (window._syncStopRestart) window._syncStopRestart();

  // Swap the global `msgs` reference to point to this tab's container
  msgs = tabs[tabId].msgsEl;

  // Flush any pending stream buffer immediately so the user sees complete content
  // rather than watching a delayed drain animation catch up
  if (streamBuffer.length) {
    flushStream();
    // Save the flushed state back
    _saveRenderState(tabId);
  }

  // Update the global `state` variable to match this tab's state
  // This is critical - send() and cancel() check this global
  var tabState = tabs[tabId].state || 'ready';
  state = tabState;
  statusEl.textContent = tabState;
  statusEl.className = 'ha-cluster-chip topbar-status ' + tabState;
  sendBtn.disabled = (tabState !== 'ready' && tabState !== 'prompting') || _loadingHistory;
  app.classList.toggle('prompting', tabState === 'prompting');

  // Tell backend
  if (window.pywebview && window.pywebview.api && window.pywebview.api.switch_tab) {
    pywebview.api.switch_tab(tabId);
  }

  // Update thinking bar for new tab
  if (tabState === 'prompting') {
    showThinking();
  } else {
    hideThinking();
  }

  // Update topbar title for this tab
  var titleEl = document.getElementById('session-title');
  if (titleEl) {
    titleEl.textContent = tabs[tabId].title || '';
    titleEl.classList.toggle('has-title', !!tabs[tabId].title);
  }

  // Scroll to bottom
  tabs[tabId].msgsEl.scrollTo({ top: tabs[tabId].msgsEl.scrollHeight });
}

function closeTab(tabId) {
  if (!tabs[tabId]) return;
  // Log who's calling us so we can catch phantom closes.
  try {
    var stack = (new Error('closeTab trace')).stack || '';
    if (window.pywebview && window.pywebview.api && window.pywebview.api.debug_log) {
      window.pywebview.api.debug_log(
        '[TAB-CLOSE] tabId=' + tabId +
        ' activeTabId=' + activeTabId +
        ' tabs=' + Object.keys(tabs).join(',') +
        ' stack=' + stack.split('\n').slice(0, 4).join(' | ')
      );
    }
  } catch (e) {}
  var tabIds = Object.keys(tabs);
  if (tabIds.length <= 1) return; // Don't close last tab

  // Tell backend to kill the process
  if (window.pywebview && window.pywebview.api && window.pywebview.api.close_tab) {
    pywebview.api.close_tab(tabId);
  }

  // Animate sidebar tab out, then remove DOM
  var tabEl = tabs[tabId].el;
  var tabMsgs = tabs[tabId].msgsEl;
  tabEl.style.setProperty('--tab-h', tabEl.offsetHeight + 'px');
  tabEl.classList.add('tab-removing');
  tabMsgs.remove();
  delete tabs[tabId];

  setTimeout(function() { if (tabEl.parentNode) tabEl.remove(); }, 200);

  // If this was the active tab, switch to another
  if (activeTabId === tabId) {
    activeTabId = null;
    var remaining = Object.keys(tabs);
    if (remaining.length) switchTab(remaining[remaining.length - 1]);
  }

  _updateTabBadge();

  // The closed tab's session (if any) is no longer "open" - surface it back
  // in the Sessions list immediately instead of waiting for the sidebar to
  // be toggled closed/reopened.
  if (typeof refreshSessions === 'function' && sidebar && sidebar.classList.contains('open')) {
    refreshSessions();
  }
}

function _escTabHtml(str) {
  return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _showWelcomeInTab(container) {
  container.appendChild(buildWelcome());
}

// --- Get open session IDs (for sidebar filtering) ---
function _getOpenSessionIds() {
  var ids = {};
  var tabIds = Object.keys(tabs);
  for (var i = 0; i < tabIds.length; i++) {
    var sid = tabs[tabIds[i]].sessionId;
    if (sid) ids[sid] = true;
  }
  return ids;
}

// Expose for 04-sidebar.js
window._getOpenSessionIds = _getOpenSessionIds;

// --- Route events by tabId ---
// Wrap the original handlers to dispatch to correct tab container

var _origAcpUpdate = window.__acpUpdate;
var _origAcpTurnEnd = window.__acpTurnEnd;
var _origAcpStateChange = window.__acpStateChange;
var _origAcpNewSession = window.__acpNewSession;
var _origAcpSessionTitle = window.__acpSessionTitle;
var _origAcpSessionLoaded = window.__acpSessionLoaded;
var _origAcpSkillActivation = window.__acpSkillActivation;
var _origAcpError = window.__acpError;

// Helper: check if event belongs to active tab
function _isActiveTab(data) {
  if (!data || !data._tabId) return true; // No tab routing = legacy single tab
  return data._tabId === activeTabId;
}

// Helper: mark a background tab as having unread content
function _markUnread(data) {
  if (!data || !data._tabId) return;
  if (data._tabId === activeTabId) return;
  var tab = tabs[data._tabId];
  if (tab && !tab.unread) {
    tab.unread = true;
    tab.el.classList.add('unread');
  }
}

// Helper: mark a background tab as "execution complete" (! indicator)
function _markDone(data) {
  if (!data || !data._tabId) return;
  if (data._tabId === activeTabId) return;
  var tab = tabs[data._tabId];
  if (tab) {
    // Don't clobber a failure. __acpError fires before __acpTurnEnd on a
    // failed prompt, so without this guard the success state would win.
    if (tab.el.classList.contains('errored')) return;
    tab.unread = true;
    tab.el.classList.remove('unread');
    tab.el.classList.add('done');
    _updateTabBadge();
  }
}

// Helper: show a transient toast notification.
// Delegates to window.HvToast (canonical ecosystem toast from 00-core.js
// initToasts). Kept as _showToast for internal callers in
// this file; new call sites should prefer window.HvToast.show(msg) directly.
function _showToast(message) {
  if (window.HvToast) {
    window.HvToast.show(message);
  }
}

// Wrap __acpUpdate: route to correct tab's messages container
window.__acpUpdate = function(update) {
  var tabId = update && update._tabId;

  // Update tab indicator state - only if tab is actually prompting
  if (tabId && tabs[tabId] && tabs[tabId].state === 'prompting') {
    tabs[tabId].el.classList.add('prompting');
  }

  if (_isActiveTab(update)) {
    // Active tab: render normally (state is already loaded)
    if (_origAcpUpdate) _origAcpUpdate(update);
  } else if (tabId && tabs[tabId]) {
    // Background tab: render using context swap
    _markUnread(update);
    _withTabContext(tabId, function() {
      if (_origAcpUpdate) _origAcpUpdate(update);
    });
  }
};

window.__acpTurnEnd = function(data) {
  var tabId = data && data._tabId;

  // Clear prompting indicator
  if (tabId && tabs[tabId]) {
    tabs[tabId].el.classList.remove('prompting');
  }

  if (_isActiveTab(data)) {
    if (_origAcpTurnEnd) _origAcpTurnEnd(data);
  } else if (tabId && tabs[tabId]) {
    // Background tab execution complete - mark as done and show toast
    _markDone(data);
    _showToast({ variant: 'success', message: 'Execution complete: ' + (tabs[tabId].title || 'Tab') });
    _withTabContext(tabId, function() {
      if (_origAcpTurnEnd) _origAcpTurnEnd(data);
    });
  }
};

window.__acpStateChange = function(data) {
  var tabId = data && data._tabId;

  // Register initial tab on first push with _tabId
  if (tabId && !_initialTabRegistered) {
    _registerInitialTab(tabId);
  }

  // Pull plan usage once, when the first tab's agent is up.
  if (data && data.state === 'ready' && !_planUsageAutoPulled && typeof refreshPlanCredits === 'function') {
    _planUsageAutoPulled = true;
    refreshPlanCredits(true);
  }

  // Per-tab loading block: an empty tab shows it while its agent starts, and
  // it goes once the tab is ready or crashed (a session load replaces it first).
  if (tabId && tabs[tabId] && tabs[tabId].msgsEl) {
    var box = tabs[tabId].msgsEl;
    if (data.state === 'starting') {
      if (tabHasNoContent(box) && !activeTabLoading(box)) showTabLoading(box, 'Starting agent');
    } else if (data.state === 'ready' || data.state === 'crashed') {
      clearTabLoading(box);
    }
  }

  // Update tab state
  if (tabId && tabs[tabId]) {
    tabs[tabId].state = data.state;
    // Update indicator classes
    tabs[tabId].el.classList.toggle('prompting', data.state === 'prompting');
    tabs[tabId].el.classList.toggle('crashed', data.state === 'crashed');
    // A new prompt supersedes the previous run's failure marker.
    if (data.state === 'prompting') {
      tabs[tabId].el.classList.remove('errored');
      tabs[tabId].el.classList.remove('done');
    }
  }

  // Only update global UI (status bar, thinking indicator) for active tab
  if (!_isActiveTab(data)) return;
  if (_origAcpStateChange) _origAcpStateChange(data);
};

window.__acpNewSession = function(data) {
  if (_isActiveTab(data)) {
    if (_origAcpNewSession) _origAcpNewSession(data);
  } else {
    var tabId = data && data._tabId;
    if (tabId && tabs[tabId]) {
      _withTabContext(tabId, function() {
        if (_origAcpNewSession) _origAcpNewSession(data);
      });
    }
  }
};

// Handle backend telling us a tab's session id changed (created lazily, loaded, or cleared).
// Keeps tabs[tabId].sessionId in sync so the sidebar's "hide open sessions" filter works,
// and refreshes the session list so the row disappears immediately.
window.__acpSessionIdChanged = function(data) {
  var tabId = data && data._tabId;
  if (!tabId || !tabs[tabId]) return;
  tabs[tabId].sessionId = data && data.sessionId ? data.sessionId : null;
  if (typeof refreshSessions === 'function' && sidebar && sidebar.classList.contains('open')) {
    refreshSessions();
  }
};

window.__acpSessionTitle = function(data) {
  var tabId = data && data._tabId;
  // Respect a manual rename - a generated title arriving after the user typed
  // their own name must not overwrite it.
  if (tabId && tabs[tabId] && tabs[tabId].titleLocked) return;
  // Update sidebar tab title
  if (tabId && tabs[tabId]) {
    var title = data.title || 'New Chat';
    tabs[tabId].title = title;
    var titleEl = tabs[tabId].el.querySelector('.sidebar-tab-item-title');
    if (titleEl) titleEl.textContent = title;
  }
  if (!_isActiveTab(data)) return;
  if (_origAcpSessionTitle) _origAcpSessionTitle(data);
};

window.__acpSessionLoaded = function(data) {
  var tabId = data && data._tabId;
  // Track session ID on the tab
  if (tabId && tabs[tabId] && data && data.sessionId) {
    tabs[tabId].sessionId = data.sessionId;
  }
  if (_isActiveTab(data)) {
    if (_origAcpSessionLoaded) _origAcpSessionLoaded(data);
    // Sync derived title to sidebar tab ONLY if tab has no real title yet
    if (tabId && tabs[tabId] && sessionTitle && tabs[tabId].title === 'New Chat') {
      tabs[tabId].title = sessionTitle;
      var titleEl = tabs[tabId].el.querySelector('.sidebar-tab-item-title');
      if (titleEl) titleEl.textContent = sessionTitle;
    }
  } else {
    if (tabId && tabs[tabId]) {
      _withTabContext(tabId, function() {
        if (_origAcpSessionLoaded) _origAcpSessionLoaded(data);
      });
      // Sync derived title only if tab has no real title yet
      var rs = tabs[tabId].renderState;
      if (rs && rs.sessionTitle && tabs[tabId].title === 'New Chat') {
        tabs[tabId].title = rs.sessionTitle;
        var bgTitleEl = tabs[tabId].el.querySelector('.sidebar-tab-item-title');
        if (bgTitleEl) bgTitleEl.textContent = rs.sessionTitle;
      }
    }
  }
};

window.__acpSkillActivation = function(data) {
  if (_isActiveTab(data)) {
    if (_origAcpSkillActivation) _origAcpSkillActivation(data);
    // Active tab (or legacy no-tab-routing case): redraw the shared chip now
    // and flag the new activation. _origAcpSkillActivation only tracks the
    // skill in activeSkills.
    if (window._syncSkillsToActiveTab) window._syncSkillsToActiveTab(true);
  } else {
    var tabId = data && data._tabId;
    if (tabId && tabs[tabId]) {
      // Background tab: track the skill in that tab's own activeSkills map
      // (via context swap) but leave the shared chip alone - it is redrawn
      // from this tab's map when the user switches to it (see switchTab()).
      _withTabContext(tabId, function() {
        if (_origAcpSkillActivation) _origAcpSkillActivation(data);
      });
    }
  }
};

window.__acpError = function(data) {
  // Errors always render into the top-of-window errorBar via the base handler,
  // regardless of which tab is active. We additionally fire a transient toast
  // so background-tab failures don't sit unseen under a different tab.
  if (_origAcpError) _origAcpError(data);

  // Mark the tab as errored so the sidebar glyph tile shows the failure X.
  // Without this, __acpTurnEnd's _markDone() would tag a failed prompt with
  // `done` and render the success pattern. `crashed` is reserved for
  // subprocess death (state machine), so prompt-level failures need their
  // own state. Cleared when the tab starts a new prompt.
  var errTabId = data && data._tabId;
  if (errTabId && tabs[errTabId]) {
    tabs[errTabId].el.classList.remove('prompting');
    tabs[errTabId].el.classList.remove('done');
    tabs[errTabId].el.classList.add('errored');
    _updateTabBadge();
  }

  if (window.HvToast && data && data.error) {
    var tabId = data._tabId;
    var prefix = '';
    if (tabId && tabs[tabId] && tabId !== activeTabId) {
      prefix = (tabs[tabId].title || 'Tab') + ': ';
    }
    var msg = String(data.error);
    // Trim very long errors so the toast stays readable - full text remains in
    // the errorBar and in the hyperagent.log file.
    if (msg.length > 240) msg = msg.slice(0, 237) + '...';
    window.HvToast.show({ variant: 'error', message: prefix + msg });
  }
};

// --- Task panel: tab-routed wrappers ---
var _origAcpTaskUpdate = window.__acpTaskUpdate;
var _origAcpTaskReset = window.__acpTaskReset;

window.__acpTaskUpdate = function(data) {
  var tabId = data && data._tabId;
  if (_isActiveTab(data)) {
    if (_origAcpTaskUpdate) _origAcpTaskUpdate(data);
  } else if (tabId && tabs[tabId]) {
    _withTabContext(tabId, function() {
      if (_origAcpTaskUpdate) _origAcpTaskUpdate(data);
    });
  }
};

window.__acpTaskReset = function(data) {
  var tabId = data && data._tabId;
  if (_isActiveTab(data)) {
    if (_origAcpTaskReset) _origAcpTaskReset(data);
  } else if (tabId && tabs[tabId]) {
    _withTabContext(tabId, function() {
      if (_origAcpTaskReset) _origAcpTaskReset(data);
    });
  }
};

// --- Keyboard shortcuts ---
document.addEventListener('keydown', function(e) {
  // Ctrl+T: new tab
  if (e.ctrlKey && e.key === 't') {
    e.preventDefault();
    createTab();
  }
  // Ctrl+W: close current tab
  if (e.ctrlKey && e.key === 'w') {
    e.preventDefault();
    if (activeTabId && Object.keys(tabs).length > 1) closeTab(activeTabId);
  }
  // Ctrl+Tab / Ctrl+Shift+Tab: cycle tabs
  if (e.ctrlKey && e.key === 'Tab') {
    e.preventDefault();
    var tabIds = Object.keys(tabs);
    if (tabIds.length <= 1) return;
    var idx = tabIds.indexOf(activeTabId);
    if (e.shiftKey) {
      idx = (idx - 1 + tabIds.length) % tabIds.length;
    } else {
      idx = (idx + 1) % tabIds.length;
    }
    switchTab(tabIds[idx]);
  }
});

// --- Register initial tab ---
// The backend creates an initial tab on startup. We register it here when we
// get the first state change with a _tabId.
var _initialTabRegistered = false;
var _planUsageAutoPulled = false;

function _registerInitialTab(tabId) {
  if (_initialTabRegistered) return;
  _initialTabRegistered = true;

  // The original #messages div becomes this tab's container
  var originalMsgs = document.getElementById('messages');

  // Create sidebar tab item for initial tab - 3-column grid: [chip] [title] [close]
  var tabEl = document.createElement('div');
  tabEl.className = 'nav-tab sidebar-tab-item active';
  tabEl.setAttribute('data-tab-id', tabId);
  tabEl.innerHTML = '<span class="glyph-tile" aria-hidden="true"></span>'
    + '<span class="sidebar-tab-item-title">New Chat</span>'
    + '<button class="sidebar-tab-item-close" data-tooltip="Close tab" aria-label="Close tab">&times;</button>';

  tabEl.querySelector('.sidebar-tab-item-title').addEventListener('click', function() {
    switchTab(tabId);
  });
  tabEl.querySelector('.sidebar-tab-item-close').addEventListener('click', function(e) {
    e.stopPropagation();
    closeTab(tabId);
  });

  sidebarTabList.appendChild(tabEl);

  tabs[tabId] = {
    el: tabEl,
    msgsEl: originalMsgs,
    title: 'New Chat',
    sessionId: null,
    state: 'starting',
    unread: false,
    renderState: _newRenderState()
  };
  activeTabId = tabId;
  // msgs is already pointing to originalMsgs from 00-core.js init

  _updateTabBadge();
  _makeTabTitleEditable(tabEl, tabId);
}

// Expose for inline handlers and keyboard shortcuts
window.createTab = createTab;
window.closeTab = closeTab;
window.switchTab = switchTab;

// Mark a manually-renamed tab with a trailing comp-colored asterisk on its
// title, signalling "edited / locked against AI overwrite". Appended as a
// child of the title span (not a grid sibling) so it can't wrap the 2-column
// row, and because once locked the title's textContent is never rewritten
// (the titleLocked guard short-circuits __acpSessionTitle/__acpSessionLoaded).
// Idempotent: safe to call on an already-marked tab.
function _ensureEditedMark(tabEl) {
  if (!tabEl) return;
  var titleEl = tabEl.querySelector('.sidebar-tab-item-title');
  if (!titleEl || titleEl.querySelector('.sidebar-tab-edited-mark')) return;
  var mark = document.createElement('span');
  mark.className = 'sidebar-tab-edited-mark';
  mark.setAttribute('data-tooltip', 'title locked');
  mark.setAttribute('aria-label', 'title locked');
  mark.textContent = '*';
  titleEl.appendChild(mark);
}

// --- Tab title editing (double-click to rename) ---
function _makeTabTitleEditable(tabEl, tabId) {
  var titleEl = tabEl.querySelector('.sidebar-tab-item-title');
  if (!titleEl) return;
  titleEl.addEventListener('dblclick', function(e) {
    e.stopPropagation();
    var current = tabs[tabId] ? tabs[tabId].title : titleEl.textContent;
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'sidebar-tab-rename-input';
    inp.value = current;
    titleEl.style.display = 'none';
    tabEl.insertBefore(inp, titleEl.nextSibling);
    inp.focus();
    inp.select();

    function commit() {
      var newTitle = inp.value.trim() || current;
      titleEl.textContent = newTitle;
      titleEl.style.display = '';
      if (inp.parentNode) inp.parentNode.removeChild(inp);
      if (tabs[tabId]) {
        tabs[tabId].title = newTitle;
        // Lock the tab against AI title overwrite. Title generation runs in a
        // background thread that can land seconds after the user renames, which
        // previously clobbered the manual name with no indication why.
        tabs[tabId].titleLocked = true;
        tabEl.classList.add('title-locked');
        tabEl.classList.remove('title-pending');
        _ensureEditedMark(tabEl);
      }
      // A pending generation for this tab is now moot - drop its activity badge.
      if (window.HaActivity) window.HaActivity.clear('title:' + tabId);
      // Persist via rename_session
      if (window.pywebview && window.pywebview.api && window.pywebview.api.rename_session) {
        pywebview.api.rename_session(null, newTitle);
      }
    }

    inp.addEventListener('keydown', function(ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
      if (ev.key === 'Escape') { ev.preventDefault(); titleEl.style.display = ''; if (inp.parentNode) inp.parentNode.removeChild(inp); }
    });
    inp.addEventListener('blur', commit);
  });
}
