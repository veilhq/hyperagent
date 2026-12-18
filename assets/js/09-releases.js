/* === Hyperagent: Releases tab === */
/* Settings tab listing every known release of Claude Code or kiro-cli, newest
   first, with a category filter. Loads when the tab opens, through
   pywebview.api.get_changelog_archive(source, refresh). */
(function () {
  "use strict";

  var TYPE_ORDER = ["Added", "Changed", "Fixed", "Security", "Deprecated"];
  var SOURCES = [["claude-code", "Claude Code"], ["kiro", "Kiro CLI"]];
  var EMPTY = {
    "claude-code": "No Claude Code release notes available. Check the network connection and refresh.",
    "kiro": "No kiro-cli notes captured yet. They are archived when kiro-cli updates."
  };
  // The upstream Claude Code file spans hundreds of releases; show the newest.
  var MAX_VERSIONS = 40;
  var REFRESH_SVG = '<svg class="icon-button-glyph" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';

  var source = null;   // null until the first load resolves the active backend
  var filter = "all";
  var data = null;
  var loading = false;
  var seq = 0;

  function api() {
    var a = window.pywebview && window.pywebview.api;
    return a && a.get_changelog_archive ? a : null;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  // True when dotted version a is newer than b.
  function isNewer(a, b) {
    var left = String(a).split("."), right = String(b).split(".");
    for (var i = 0; i < Math.max(left.length, right.length); i++) {
      var diff = (parseInt(left[i], 10) || 0) - (parseInt(right[i], 10) || 0);
      if (diff) return diff > 0;
    }
    return false;
  }

  function chip(text, cls) {
    return el("span", "status-chip " + cls, text);
  }

  function renderControls() {
    var box = document.getElementById("rl-controls");
    if (!box || !window.HvSettings) return;
    box.innerHTML = "";
    var refresh = el("button", "icon-button");
    refresh.type = "button";
    refresh.setAttribute("aria-label", "Refresh release notes");
    refresh.setAttribute("data-tooltip", "Refresh release notes");
    refresh.setAttribute("data-testid", "releases-refresh");
    refresh.innerHTML = REFRESH_SVG;
    refresh.disabled = loading;
    refresh.addEventListener("click", function () { load(true); });
    var sourceCtl = el("span", "rl-source");
    sourceCtl.appendChild(HvSettings.segmented(SOURCES, source, function (value) {
      source = value;
      filter = "all";
      load(false);
    }, "releases-source-"));
    sourceCtl.appendChild(refresh);
    box.appendChild(HvSettings.row("Source", "Release notes for this agent.", sourceCtl));
    var filters = [["all", "All"]].concat(TYPE_ORDER.map(function (t) { return [t, t]; }));
    box.appendChild(HvSettings.row("Show", "Limit the list to one kind of change.",
      HvSettings.segmented(filters, filter, function (value) {
        filter = value;
        renderControls();
        applyFilter();
      }, "releases-filter-")));
  }

  function renderVersion(v, index, installed) {
    var buckets = {};
    (v.entries || []).forEach(function (e) {
      (buckets[e.type] = buckets[e.type] || []).push(e);
    });
    var pending = installed && isNewer(v.version, installed);
    var block = el("section", "settings-panel rl-version" + (index === 0 ? " is-latest" : "") + (pending ? " is-new" : ""));
    block.style.setProperty("--rl-index", String(Math.min(index, 8)));
    block.setAttribute("data-testid", "releases-version");

    var head = el("div", "rl-version-head");
    head.appendChild(el("span", "rl-version-num", "v" + v.version));
    if (v.date) head.appendChild(el("span", "rl-version-date", v.date));
    if (index === 0) head.appendChild(chip("Latest", "status-chip-filled rl-flag"));
    if (pending) head.appendChild(chip("Update", "rl-flag rl-flag-new"));
    if (installed === v.version) head.appendChild(chip("Installed", "rl-flag rl-flag-installed"));
    var summary = el("span", "rl-summary");
    TYPE_ORDER.forEach(function (type) {
      var n = (buckets[type] || []).length;
      if (!n) return;
      var c = chip(HvUtils.pad2(n) + " " + type, "rl-summary-chip");
      c.setAttribute("data-type", type);
      summary.appendChild(c);
    });
    head.appendChild(summary);
    block.appendChild(head);

    TYPE_ORDER.forEach(function (type) {
      var items = buckets[type];
      if (!items || !items.length) return;
      var group = el("div", "rl-group");
      group.setAttribute("data-type", type);
      var gh = el("div", "rl-group-head");
      gh.appendChild(el("span", "label-badge rl-type-badge", type));
      gh.appendChild(el("span", "rl-group-count", HvUtils.pad2(items.length)));
      group.appendChild(gh);
      items.forEach(function (e) {
        var row = el("div", "rl-entry");
        if (e.tag) row.appendChild(chip(e.tag, "rl-entry-tag"));
        row.appendChild(el("span", "rl-entry-text", e.text || ""));
        group.appendChild(row);
      });
      block.appendChild(group);
    });
    return block;
  }

  function applyFilter() {
    document.querySelectorAll("#rl-list .rl-group").forEach(function (g) {
      g.hidden = filter !== "all" && g.getAttribute("data-type") !== filter;
    });
  }

  function renderList() {
    var list = document.getElementById("rl-list");
    var meta = document.getElementById("rl-meta");
    if (!list) return;
    list.innerHTML = "";
    if (loading) {
      list.appendChild(el("div", "rl-empty", "Loading release notes..."));
      if (meta) meta.textContent = "";
      return;
    }
    if (!data || !data.ok) {
      list.appendChild(el("div", "rl-empty", "Could not load release notes: " + ((data && data.error) || "unknown error")));
      if (meta) meta.textContent = "";
      return;
    }
    var all = data.versions || [];
    if (!all.length) {
      list.appendChild(el("div", "rl-empty", EMPTY[source] || EMPTY.kiro));
      if (meta) meta.textContent = "";
      return;
    }
    var shown = all.slice(0, MAX_VERSIONS);
    if (meta) {
      var text = all.length > shown.length
        ? "Latest " + shown.length + " of " + all.length + " versions"
        : all.length + " version" + (all.length === 1 ? "" : "s");
      if (data.installed) text += " - running v" + data.installed;
      if (data.latest) text += " - v" + data.latest + " available in the App tab";
      meta.textContent = text;
    }
    shown.forEach(function (v, i) { list.appendChild(renderVersion(v, i, data.installed)); });
    applyFilter();
  }

  function load(refresh) {
    var a = api();
    if (!a) return;
    var mine = ++seq;
    loading = true;
    renderControls();
    renderList();
    a.get_changelog_archive(source, !!refresh).then(function (result) {
      if (mine !== seq) return;
      data = result;
      if (result && result.source) source = result.source;
      loading = false;
      renderControls();
      renderList();
    }).catch(function (err) {
      if (mine !== seq) return;
      data = { ok: false, error: String(err) };
      loading = false;
      renderControls();
      renderList();
    });
  }

  // Called by the settings view whenever the Releases tab is shown.
  window._releasesRender = function () {
    if (data || loading) return;
    load(false);
  };
})();
