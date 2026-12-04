/* === Hyperagent: Settings View === */
/* A page over the chat area, opened from the gear in the input icon row: a
   folder-tab rail (Session, Agent, App) over card panels of label-and-control
   rows. The pickers keep their own modules and render into it through small
   render hooks, using the row helpers on window.HaSettings. */
(function () {
  "use strict";

  var currentTab = "session";

  function view() {
    return document.getElementById("settings-view");
  }

  function isOpen() {
    var el = view();
    return !!el && !el.hidden;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // A label-and-control row: name and description on the left, the control on the right.
  function row(name, desc, control) {
    var r = el("div", "settings-row");
    var text = el("div", "settings-row-text");
    text.appendChild(el("span", "settings-row-name", name));
    text.appendChild(el("p", "settings-row-desc", desc || ""));
    r.appendChild(text);
    if (control) r.appendChild(control);
    return r;
  }

  // A segmented control; options are [value, label] pairs, testPrefix + value tags each option.
  function segmented(options, current, onPick, testPrefix) {
    var track = el("div", "segmented");
    var index = 0;
    options.forEach(function (opt, i) {
      var btn = el("button", "segmented-option", opt[1]);
      btn.type = "button";
      var on = opt[0] === current;
      if (on) index = i;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      if (testPrefix) btn.setAttribute("data-testid", testPrefix + opt[0]);
      btn.addEventListener("click", function () { if (!on) onPick(opt[0]); });
      track.appendChild(btn);
    });
    track.style.setProperty("--segment-count", String(options.length || 1));
    track.style.setProperty("--segment-index", String(index));
    return track;
  }

  // An on/off switch; onToggle receives the new state.
  function switchControl(on, onToggle, testId) {
    var btn = el("button", "switch");
    btn.type = "button";
    btn.setAttribute("role", "switch");
    btn.setAttribute("aria-checked", on ? "true" : "false");
    if (testId) btn.setAttribute("data-testid", testId);
    btn.appendChild(el("span", "switch-goo"));
    btn.addEventListener("click", function () { onToggle(!on); });
    return btn;
  }

  window.HaSettings = { row: row, segmented: segmented, switchControl: switchControl };

  // Shows one settings tab and its panels.
  function selectTab(name) {
    currentTab = name;
    document.querySelectorAll("#settings-tabs .settings-tab").forEach(function (btn) {
      var on = btn.getAttribute("data-tab") === name;
      btn.classList.toggle("nav-tab-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
    });
    document.querySelectorAll("#settings-view .settings-tab-panel").forEach(function (panel) {
      panel.hidden = panel.id !== "settings-tab-" + name;
    });
  }

  // Escape closes the view before any other Escape handler runs.
  function onKey(e) {
    if (e.key !== "Escape" || !isOpen()) return;
    e.stopPropagation();
    closeSettingsView();
  }

  // Renders every picker into the view.
  function renderAll() {
    ["_backendPickerRender", "_effortPickerRender", "_skillsPickerRender", "_defaultModelRender", "_changelogRefresh"].forEach(function (name) {
      if (typeof window[name] === "function") window[name]();
    });
    var a = window.pywebview && window.pywebview.api;
    if (a && a.get_status_sprite && typeof syncStatusSpriteButton === "function") {
      a.get_status_sprite().then(syncStatusSpriteButton).catch(function () {});
    }
  }

  // Opens the settings view on the last tab shown.
  function openSettingsView() {
    var root = view();
    if (!root || isOpen()) return;
    window._settingsViewOpen = true;
    selectTab(currentTab);
    renderAll();
    root.hidden = false;
    document.addEventListener("keydown", onKey, true);
    var btn = document.getElementById("settings-btn");
    if (btn) btn.setAttribute("aria-pressed", "true");
    var close = root.querySelector(".settings-close");
    if (close) close.focus();
  }

  // Closes the settings view and returns focus to the input.
  function closeSettingsView() {
    var root = view();
    if (!root || !isOpen()) return;
    window._settingsViewOpen = false;
    document.removeEventListener("keydown", onKey, true);
    root.hidden = true;
    var btn = document.getElementById("settings-btn");
    if (btn) btn.setAttribute("aria-pressed", "false");
    var input = document.getElementById("input");
    if (input) input.focus();
  }

  window.openSettingsView = openSettingsView;
  window.closeSettingsView = closeSettingsView;
  window.toggleSettingsView = function () {
    if (isOpen()) closeSettingsView();
    else openSettingsView();
  };

  // Ctrl+, toggles the view from anywhere.
  document.addEventListener("keydown", function (e) {
    if (e.key === "," && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();
      window.toggleSettingsView();
    }
  });

  // The gear stays live while release notes are unseen or an update waits to be installed.
  var updatePending = false;
  function syncGearCue() {
    var gear = document.getElementById("settings-btn");
    var version = document.getElementById("cli-version");
    if (gear) gear.classList.toggle("has-new", updatePending || (!!version && version.classList.contains("has-new")));
  }

  // Shows or hides the header update readout and the App tab glyph; pass no target version to hide.
  window._settingsUpdateSync = function (fromVersion, toVersion) {
    updatePending = !!toVersion;
    var box = document.getElementById("settings-update");
    var text = document.getElementById("settings-update-text");
    var tabGlyph = document.getElementById("settings-tab-update");
    if (box) box.hidden = !updatePending;
    if (tabGlyph) tabGlyph.hidden = !updatePending;
    if (text && updatePending) {
      text.textContent = "Update available " + (fromVersion ? "v" + fromVersion + " -> " : "") + "v" + toVersion;
    }
    syncGearCue();
  };

  // Jumps to the CLI update row on the App tab.
  window.reviewCliUpdate = function () {
    selectTab("app");
    var target = document.getElementById("cli-version-update");
    if (!target || target.hidden) target = document.getElementById("settings-section-version");
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    var btn = document.getElementById("cli-version-update-btn");
    if (btn && !btn.disabled && !target.hidden) btn.focus();
  };

  // Mirrors the CLI what's-new cue and the skill-load pulse onto the gear.
  function mirrorCues() {
    var gear = document.getElementById("settings-btn");
    var version = document.getElementById("cli-version");
    var skills = document.getElementById("skills-picker-btn");
    if (!gear || !window.MutationObserver) return;
    if (version) {
      new MutationObserver(syncGearCue).observe(version, { attributes: true, attributeFilter: ["class"] });
      syncGearCue();
    }
    if (skills) {
      new MutationObserver(function () {
        if (!skills.classList.contains("skills-picker-pulse") || isOpen()) return;
        gear.classList.remove("skills-picker-pulse");
        void gear.offsetWidth;
        gear.classList.add("skills-picker-pulse");
      }).observe(skills, { attributes: true, attributeFilter: ["class"] });
    }
  }

  function wireTabs() {
    var rail = document.getElementById("settings-tabs");
    if (!rail) return;
    rail.querySelectorAll(".settings-tab").forEach(function (btn) {
      btn.addEventListener("click", function () { selectTab(btn.getAttribute("data-tab")); });
    });
    if (window.HvTabs && window.HvTabs.register) {
      window.HvTabs.register({
        tablist: rail,
        tabSelector: ".settings-tab",
        onSelect: function (btn) { selectTab(btn.getAttribute("data-tab")); }
      });
    }
  }

  function init() {
    mirrorCues();
    wireTabs();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
