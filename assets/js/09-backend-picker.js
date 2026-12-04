/* === Hyperagent: Backend Picker === */
/* Settings-view rows that select the agent backend (kiro-cli or Claude Code).
   The backend is resolved once per app process, so a change is saved via
   pywebview.api.set_backend and applied by pywebview.api.restart_app. */
(function () {
  "use strict";

  var info = null;

  function api() {
    return window.pywebview && window.pywebview.api;
  }

  function updateLabel() {
    var label = document.getElementById("backend-picker-label");
    if (!label || !info) return;
    var pending = info.selected !== info.active;
    label.textContent = info.activeName + (pending ? " *" : "");
    window._activeBackendName = info.activeName;
    var ver = document.getElementById("cli-version");
    var vtip = ver && ver.getAttribute("data-tooltip");
    if (vtip) ver.setAttribute("data-tooltip", vtip.replace(/^[^v]*(?= ?v\d)/, info.activeName + " CLI"));
    var btn = document.getElementById("backend-picker-btn");
    if (btn) {
      var tip = pending
        ? "Agent backend - restart to switch to " + nameFor(info.selected)
        : "Agent backend";
      btn.setAttribute("data-tooltip", tip);
      btn.setAttribute("aria-label", tip);
    }
  }

  function nameFor(id) {
    var opt = ((info && info.options) || []).find(function (o) { return o.id === id; });
    return (opt && opt.name) || id;
  }

  // Draws the Agent row (a segmented choice) and, while a switch is pending, a restart row.
  function render() {
    var list = document.getElementById("backend-picker-list");
    if (!list || !info || !window.HaSettings) return;
    var S = window.HaSettings;
    list.innerHTML = "";
    var pending = info.selected !== info.active;
    var options = info.options.map(function (o) { return [o.id, o.name]; });
    var desc = "Running " + info.activeName + "." + (pending ? " Restart to switch to " + nameFor(info.selected) + "." : "");
    list.appendChild(S.row("Agent", desc, S.segmented(options, info.selected, onPick, "backend-option-")));
    if (pending) {
      var restart = document.createElement("button");
      restart.type = "button";
      restart.className = "action-button action-button-primary";
      restart.textContent = "Restart now";
      restart.setAttribute("data-testid", "restart-backend-button");
      restart.addEventListener("click", onRestart);
      list.appendChild(S.row("Restart", "Closes and reopens the app on " + nameFor(info.selected) + ".", restart));
    }
  }

  function onPick(id) {
    var a = api();
    if (!a || !a.set_backend || !info || id === info.selected) return;
    a.set_backend(id).then(function (res) {
      if (!res || !res.ok) {
        if (window.HvToast) window.HvToast.error((res && res.error) || "Backend switch failed");
        return;
      }
      info.selected = id;
      updateLabel();
      render();
    }).catch(function (err) {
      if (window.HvToast) window.HvToast.error("Backend switch failed: " + err);
    });
  }

  function onRestart() {
    var a = api();
    if (a && a.restart_app) a.restart_app();
  }

  var picker = HvDisclosure.register({
    trigger: "backend-picker-btn",
    panel: "backend-picker-dropdown",
    host: "backend-picker",
    triggerOpenClass: "model-picker-open",
    onOpen: function () { render(); }
  });

  window.toggleBackendPicker = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    picker.toggle();
  };

  // Lets the settings view draw the backend list inline.
  window._backendPickerRender = render;

  function seed() {
    api().get_backend_info().then(function (data) {
      if (!data) return;
      info = data;
      updateLabel();
      if (window._settingsViewOpen) render();
    }).catch(function () { /* bridge not ready; label stays as placeholder */ });
  }

  function start() {
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      var a = api();
      if (a && a.get_backend_info) {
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
