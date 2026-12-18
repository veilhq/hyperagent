/* === Hyperagent: Effort Picker === */
/* Settings-view rows that set the session's effort level via
   pywebview.api.set_effort, plus the ultracode switch and its limits.

   Backend contract:
   - Python pushes __acpEffort({current, options, _tabId}) after session
     new/load, model switches, effort changes, config updates, and tab switches.
   - options[i] = {value, name}; an empty list means the current agent/model has
     no effort setting, which hides the picker. */
(function () {
  "use strict";

  var latest = { current: null, options: [], ultracode: { supported: false, on: false, mode: "once", budget: 150000, agentCap: 5, threshold: 70 } };

  // Choices offered for each ultracode limit.
  var LIMIT_PRESETS = {
    budget: [50000, 100000, 150000, 300000, 500000, 1000000, 2000000],
    agentCap: [2, 3, 5, 10, 20],
    threshold: [50, 60, 70, 80, 90, 100]
  };

  function api() {
    return window.pywebview && window.pywebview.api;
  }

  function nameFor(value) {
    var opt = latest.options.find(function (o) { return o.value === value; });
    return (opt && opt.name) || value || "effort";
  }

  // Window-level ultracode marks: the app root, the status chip, and (set per
  // tab in __acpEffort) the sidebar tab. All follow the active tab's state.
  function applyWindowState() {
    var on = !!latest.ultracode.on;
    var app = document.getElementById("app");
    if (app) app.classList.toggle("ultracode", on);
    var chip = document.getElementById("status-ultracode");
    if (chip) chip.hidden = !on;
  }

  function updateChip() {
    var host = document.getElementById("effort-picker");
    if (host) host.hidden = !latest.options.length;
    var label = document.getElementById("effort-picker-label");
    if (label) {
      var text = latest.current ? nameFor(latest.current) : "effort";
      var suffix = latest.ultracode.mode === "once" ? " + ultracode x1" : " + ultracode";
      label.textContent = latest.ultracode.on ? text + suffix : text;
    }
    applyWindowState();
  }

  // Draws the Level row and, where the backend supports it, the ultracode switch and limit rows.
  function render() {
    var list = document.getElementById("effort-picker-list");
    if (!list || !window.HaSettings) return;
    var S = window.HaSettings;
    list.innerHTML = "";
    if (latest.options.length) {
      var levels = latest.options.map(function (o) { return [o.value, o.name]; });
      list.appendChild(S.row("Level", "How much the model thinks before it answers.",
        S.segmented(levels, latest.current, onPick, "effort-option-")));
    }
    if (!latest.ultracode.supported) return;
    var uc = latest.ultracode;
    list.appendChild(S.row("Ultracode", "Multi-agent orchestration, sent with each prompt in this tab.",
      S.switchControl(uc.on, onToggleUltracode, "effort-option-ultracode")));
    list.appendChild(S.row("Arming", "One prompt disarms after it sends.",
      S.segmented([["once", "One prompt"], ["stay", "Stays armed"]], uc.mode,
        function (v) { setLimit({ mode: v }); }, "effort-ultracode-mode-")));
    list.appendChild(S.row("Budget", "Output-token target sent with the prompt.",
      presetControl("budget", uc.budget, formatTokens, "effort-ultracode-budget-")));
    list.appendChild(S.row("Agent cap", "Most agents a workflow may launch.",
      presetControl("agentCap", uc.agentCap, String, "effort-ultracode-cap-")));
    list.appendChild(S.row("Usage guard", "Ultracode will not arm above this share of plan usage.",
      presetControl("threshold", uc.threshold, function (v) { return v + "%"; }, "effort-ultracode-guard-")));
  }

  // A segmented control over a limit's presets; a saved value outside them joins in order.
  function presetControl(key, current, label, testPrefix) {
    var values = LIMIT_PRESETS[key].slice();
    if (values.indexOf(current) === -1) values.push(current);
    values.sort(function (x, y) { return x - y; });
    var options = values.map(function (v) { return [v, label(v)]; });
    return window.HaSettings.segmented(options, current, function (v) {
      var change = {};
      change[key] = v;
      setLimit(change);
    }, testPrefix);
  }

  function formatTokens(n) {
    return n >= 1000000 ? n / 1000000 + "M" : Math.round(n / 1000) + "k";
  }

  function setLimit(change) {
    var a = api();
    if (!a || !a.set_ultracode_limits) return;
    // Optimistic: Python re-pushes the authoritative limits.
    Object.keys(change).forEach(function (k) { latest.ultracode[k] = change[k]; });
    updateChip();
    refresh();
    a.set_ultracode_limits(change.mode || null, change.budget || null, change.agentCap || null, change.threshold || null)
      .catch(function (err) {
        if (window.HvToast) window.HvToast.error("Ultracode limit change failed: " + err);
      });
  }

  function onToggleUltracode(on) {
    picker.close();
    var a = api();
    if (!a || !a.set_ultracode) return;
    // Optimistic: Python re-pushes the authoritative state.
    latest.ultracode.on = on;
    updateChip();
    refresh();
    // A refused change (usage guard) shows its own notice and the pushed state reverts the chip.
    a.set_ultracode(on).catch(function (err) {
      if (window.HvToast) window.HvToast.error("Ultracode change failed: " + err);
    });
  }

  // !: flip ultracode for the active tab when not typing (no-op where unsupported).
  document.addEventListener("keydown", function (e) {
    if (e.key !== "!" || e.ctrlKey || e.altKey || e.metaKey) return;
    var ae = document.activeElement;
    if (ae && (ae.tagName === "TEXTAREA" || ae.tagName === "INPUT" || ae.isContentEditable)) return;
    e.preventDefault();
    if (latest.ultracode.supported) onToggleUltracode(!latest.ultracode.on);
  });

  function onPick(value) {
    picker.close();
    var a = api();
    if (!a || !a.set_effort || value === latest.current) return;
    // Optimistic: Python re-pushes the authoritative state (or an error toast).
    latest.current = value;
    updateChip();
    refresh();
    a.set_effort(value).then(function (ok) {
      if (!ok && window.HvToast) window.HvToast.error("Effort change failed");
    }).catch(function (err) {
      if (window.HvToast) window.HvToast.error("Effort change failed: " + err);
    });
  }

  var picker = HvDisclosure.register({
    trigger: "effort-picker-btn",
    panel: "effort-picker-dropdown",
    host: "effort-picker",
    triggerOpenClass: "model-picker-open",
    onOpen: function () { render(); }
  });

  window.toggleEffortPicker = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    picker.toggle();
  };

  // Redraws the list wherever it is showing: the dropdown or the settings view.
  function refresh() {
    if (picker.isOpen() || window._settingsViewOpen) render();
  }
  window._effortPickerRender = render;

  window.__acpEffort = function (data) {
    if (!data || typeof data !== "object") return;
    var uc = data.ultracode || {};
    // The sidebar tab marks ultracode whichever tab is active.
    if (data._tabId && typeof tabs !== "undefined" && tabs[data._tabId] && tabs[data._tabId].el) {
      tabs[data._tabId].el.classList.toggle("ultracode", !!uc.on);
    }
    // Each tab has its own effort; only the active tab's state drives the chip.
    if (data._tabId && typeof activeTabId !== "undefined" && activeTabId && data._tabId !== activeTabId) return;
    latest.current = data.current || null;
    latest.options = Array.isArray(data.options) ? data.options : [];
    latest.ultracode = {
      supported: !!uc.supported, on: !!uc.on, mode: uc.mode || "once",
      budget: uc.budget || latest.ultracode.budget, agentCap: uc.agentCap || latest.ultracode.agentCap,
      threshold: uc.threshold || latest.ultracode.threshold
    };
    updateChip();
    refresh();
  };

  function seed() {
    api().get_effort().then(function (state) {
      if (state) window.__acpEffort(state);
    }).catch(function () { /* bridge not ready; chip stays hidden */ });
  }

  function start() {
    updateChip();
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      var a = api();
      if (a && a.get_effort) {
        clearInterval(iv);
        seed();
      } else if (tries > 40) {
        clearInterval(iv);
      }
    }, 250);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
