/* === Hyperagent: Stop -> Restart === */
/* When the agent ignores a Stop (or a turn cannot be stopped), the Stop slot
   comes back reading Restart and restarts that tab's agent. The cue is per tab
   and clears on the next turn, a restart, or a crash. */
(function () {
  "use strict";

  function sync() {
    var stuck = !!(tabs[activeTabId] && tabs[activeTabId].stuck);
    app.classList.toggle("agent-stuck", stuck);
    cancelBtn.textContent = stuck ? "Restart" : "Stop";
    if (stuck) {
      cancelBtn.setAttribute("data-tooltip", "Agent ignored Stop - restart it");
      cancelBtn.setAttribute("aria-label", "Restart agent");
    } else {
      cancelBtn.removeAttribute("data-tooltip");
      cancelBtn.removeAttribute("aria-label");
    }
  }

  window.__acpCancelIgnored = function (data) {
    var tabId = (data && data._tabId) || activeTabId;
    if (!tabs[tabId]) return;
    tabs[tabId].stuck = true;
    if (tabId === activeTabId) sync();
  };

  var _innerStateChange = window.__acpStateChange;
  window.__acpStateChange = function (data) {
    var tabId = data && data._tabId;
    var prev = tabId && tabs[tabId] ? tabs[tabId].state : null;
    if (_innerStateChange) _innerStateChange(data);
    var tab = tabId && tabs[tabId];
    if (!tab || !tab.stuck) return;
    // Any real transition (new turn, turn settled, restart, crash) retires the cue.
    if (data.state !== prev) {
      tab.stuck = false;
      if (tabId === activeTabId) sync();
    }
  };

  window.StopRestart = {
    // Restarts the active tab's agent when it is flagged stuck; returns true when it did.
    handleClick: function () {
      var tab = tabs[activeTabId];
      if (!tab || !tab.stuck) return false;
      tab.stuck = false;
      sync();
      pywebview.api.reconnect(activeTabId);
      return true;
    }
  };
  window._syncStopRestart = sync;
})();
