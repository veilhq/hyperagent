/* === Hyperagent: Agent Picker === */
/* Settings-view row that swaps the tab's main-thread agent via
   pywebview.api.set_agent, plus the label and tone agent messages carry.

   Backend contract:
   - Python pushes __acpAgent({current, options, agent, _tabId}) after session
     new/load, agent changes, config updates, and tab switches.
   - options[i] = {value, name, description}; an empty list means the session
     offers no agent choice, which hides the section.
   - agent is the custom agent's name, or null for the default agent.
   - Python pushes __acpAgentSwitched({agent, previous, skill, _tabId}) when a
     loaded skill switched the tab's agent at turn end. */
(function () {
  "use strict";

  var latest = { current: null, options: [] };
  var colors = {}; // agent name -> color declared in its definition
  // Hues a definition's `color` can name, mapped in 02-messages.css.
  var TONES = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"];
  // Tones for agents that declare none; green and red stay with the default agent and errors.
  var FALLBACK = ["blue", "purple", "orange", "cyan", "yellow", "pink"];

  function api() {
    return window.pywebview && window.pywebview.api;
  }

  // Stable tone for an agent: its declared color, else one picked from its name.
  function toneFor(name, color) {
    if (!name) return "";
    var declared = String(color || colors[name] || "").toLowerCase();
    if (TONES.indexOf(declared) !== -1) return declared;
    var hash = 0;
    for (var i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    return FALLBACK[hash % FALLBACK.length];
  }

  // Custom agent of the tab being drawn (a background tab mid-render, else the active one); null for the default.
  function activeAgent() {
    if (typeof tabs === "undefined") return null;
    var tabId = (typeof renderTabId !== "undefined" && renderTabId) || (typeof activeTabId !== "undefined" ? activeTabId : null);
    return tabId && tabs[tabId] ? tabs[tabId].agent || null : null;
  }

  // Marks an agent message with the agent that wrote it: role text and tone.
  window.labelAgentMsg = function (el, name) {
    var role = el && el.querySelector(".msg-role");
    if (!role) return;
    role.textContent = name || "Agent";
    if (name) el.setAttribute("data-agent-tone", toneFor(name));
    else el.removeAttribute("data-agent-tone");
  };
  window.activeAgentName = activeAgent;
  window.agentToneFor = toneFor;

  function render() {
    var section = document.getElementById("settings-section-agent");
    var list = document.getElementById("agent-picker-list");
    if (!section || !list || !window.HaSettings) return;
    section.hidden = !latest.options.length;
    list.innerHTML = "";
    if (!latest.options.length) return;
    var picked = latest.options.find(function (o) { return o.value === latest.current; });
    list.appendChild(window.HaSettings.row("Main agent", (picked && picked.description) || "Runs this tab's conversation.",
      agentSelect()));
  }

  // A select rather than a segmented control: the agent list grows with each definition.
  function agentSelect() {
    var select = document.createElement("select");
    select.className = "form-select settings-select";
    select.setAttribute("aria-label", "Main agent");
    select.setAttribute("data-testid", "settings-agent-select");
    latest.options.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.name || o.value;
      select.appendChild(opt);
    });
    select.value = latest.current || "";
    select.addEventListener("change", function () { onPick(select.value); });
    return select;
  }
  window._agentPickerRender = render;

  function onPick(value) {
    var a = api();
    if (!a || !a.set_agent || value === latest.current) return;
    // Optimistic: Python re-pushes the authoritative state (or an error toast).
    latest.current = value;
    render();
    a.set_agent(value).then(function (ok) {
      if (!ok && window.HvToast) window.HvToast.error("Agent change failed");
    }).catch(function (err) {
      if (window.HvToast) window.HvToast.error("Agent change failed: " + err);
    });
  }

  function loadColors() {
    var a = api();
    if (!a || !a.list_agent_definitions) return;
    a.list_agent_definitions().then(function (found) {
      (found || []).forEach(function (d) { if (d.color) colors[d.name] = d.color; });
    }).catch(function () { /* fall back to name-derived tones */ });
  }

  window.__acpAgent = function (data) {
    if (!data || typeof data !== "object") return;
    var tabId = data._tabId || (typeof activeTabId !== "undefined" ? activeTabId : null);
    var tab = tabId && typeof tabs !== "undefined" ? tabs[tabId] : null;
    if (tab && (tab.agent || null) !== (data.agent || null)) {
      tab.agent = data.agent || null;
      if (window.sidebarAgents) window.sidebarAgents.redraw();
    }
    // Each tab has its own agent; only the active tab's state drives the picker.
    if (data._tabId && typeof activeTabId !== "undefined" && activeTabId && data._tabId !== activeTabId) return;
    latest.current = data.current || null;
    latest.options = Array.isArray(data.options) ? data.options : [];
    render();
  };

  // A loaded skill switched a tab's agent at turn end; the toast offers an undo for that tab.
  window.__acpAgentSwitched = function (data) {
    if (!data || !data.agent || !window.HvToast) return;
    var a = api();
    var tabId = data._tabId || null;
    var previous = data.previous || "default";
    window.HvToast.show({
      variant: "info",
      message: "Switched to " + data.agent + " (" + (data.skill || "a skill") + " loaded)",
      duration: 10000,
      dedupeKey: "agent-switch-" + (tabId || "") + "-" + data.agent,
      action: a && a.set_agent ? {
        label: "Undo",
        onClick: function () {
          a.set_agent(previous, tabId).then(function (ok) {
            if (!ok && window.HvToast) window.HvToast.error("Agent change failed");
          }).catch(function (err) {
            if (window.HvToast) window.HvToast.error("Agent change failed: " + err);
          });
        }
      } : undefined
    });
  };

  function start() {
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      var a = api();
      if (a && a.get_agent) {
        clearInterval(iv);
        loadColors();
        a.get_agent().then(function (state) { if (state) window.__acpAgent(state); }).catch(function () {});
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
