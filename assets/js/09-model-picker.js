/* === Hyperagent: Model Picker === */
/* Topbar dropdown that switches the active kiro-cli model via
   pywebview.api.set_model, and can pin a global default via
   pywebview.api.set_default_model.

   Backend contract:
   - Python pushes __acpModels({currentModelId, availableModels, defaultModelId})
     after session/new, session/load, session/set_model.
   - availableModels[i] = {modelId, name, description}
   - defaultModelId = the agent's global default model (kiro-cli's
     chat.defaultModel; `model` in Claude Code's user settings).
*/
(function () {
  "use strict";

  // Latest snapshot pushed from Python. Kept at module scope so the dropdown
  // can re-render on demand without another RPC round-trip.
  var latest = { currentModelId: null, availableModels: [], defaultModelId: null };

  // --- Grouping ---
  // Group models by family for scannability. The registry names are stable
  // enough to key off simple prefix matches. New families should fall into
  // "Other" until we add an explicit rule.
  function groupFor(id) {
    if (!id) return "Other";
    if (id === "auto" || id === "default") return "Auto";
    if (id === "opus" || id === "sonnet" || id === "haiku" || id === "fable") return "Latest";
    if (id.indexOf("claude-opus") === 0) return "Claude Opus";
    if (id.indexOf("claude-sonnet") === 0) return "Claude Sonnet";
    if (id.indexOf("claude-haiku") === 0) return "Claude Haiku";
    if (id.indexOf("claude-fable") === 0) return "Claude Fable";
    if (id.indexOf("gpt-") === 0) return "GPT";
    if (id.indexOf("deepseek") === 0) return "DeepSeek";
    if (id.indexOf("minimax") === 0) return "MiniMax";
    if (id.indexOf("glm") === 0) return "GLM";
    if (id.indexOf("qwen") === 0) return "Qwen";
    return "Other";
  }

  var GROUP_ORDER = [
    "Auto", "Latest", "Claude Opus", "Claude Sonnet", "Claude Haiku", "Claude Fable",
    "GPT", "DeepSeek", "MiniMax", "GLM", "Qwen", "Other",
  ];

  // --- Rendering ---

  function shortName(modelId) {
    // The registry returns modelId and name; we display name if present, else id.
    var m = (latest.availableModels || []).find(function (x) { return x.modelId === modelId; });
    return (m && m.name) || modelId || "model";
  }

  function updateButtonLabel() {
    var btn = document.getElementById("model-picker-label");
    if (btn) btn.textContent = latest.currentModelId ? shortName(latest.currentModelId) : "model";
    var defEl = document.getElementById("model-picker-default");
    if (defEl) defEl.textContent = latest.defaultModelId || "\u2014";
  }

  function renderDropdown() {
    var list = document.getElementById("model-picker-list");
    if (!list) return;
    list.innerHTML = "";

    var models = latest.availableModels || [];
    if (!models.length) {
      var empty = document.createElement("div");
      empty.className = "model-picker-group-header";
      empty.textContent = "no models available";
      list.appendChild(empty);
      return;
    }

    // Bucket by group
    var buckets = {};
    models.forEach(function (m) {
      var g = groupFor(m.modelId);
      (buckets[g] = buckets[g] || []).push(m);
    });

    GROUP_ORDER.forEach(function (g) {
      var items = buckets[g];
      if (!items || !items.length) return;
      var hdr = document.createElement("div");
      hdr.className = "model-picker-group-header";
      hdr.textContent = g;
      list.appendChild(hdr);
      items.forEach(function (m) { list.appendChild(renderItem(m)); });
    });
  }

  function renderItem(model) {
    var row = document.createElement("button");
    row.className = "model-picker-item";
    row.type = "button";
    row.dataset.modelId = model.modelId;
    if (model.modelId === latest.currentModelId) row.classList.add("is-current");

    var body = document.createElement("div");
    body.className = "model-picker-item-body";

    var name = document.createElement("span");
    name.className = "model-picker-item-name";
    name.textContent = model.name || model.modelId;
    body.appendChild(name);

    if (model.description) {
      var desc = document.createElement("span");
      desc.className = "model-picker-item-desc";
      desc.textContent = model.description;
      body.appendChild(desc);
    }

    row.appendChild(body);

    var meta = document.createElement("div");
    meta.className = "model-picker-item-meta";

    if (typeof model.rateMultiplier === "number") {
      var rate = document.createElement("span");
      rate.className = "model-picker-item-rate";
      var rm = model.rateMultiplier;
      // Tier the rate visually so expensive models stand out:
      //   <0.5   cheap    (accent - green by default)
      //   0.5-1.5 normal   (muted)
      //   1.5-2.0 warm     (amber)
      //   >=2.0  premium  (comp - red by default)
      var tier = "normal";
      if (rm < 0.5) tier = "cheap";
      else if (rm >= 2.0) tier = "premium";
      else if (rm >= 1.5) tier = "warm";
      rate.dataset.tier = tier;
      // ×2.2, ×0.25 etc. Format: strip trailing zeros without over-trimming.
      var rmText = (rm === Math.floor(rm)) ? rm.toString() : rm.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
      rate.textContent = "\u00d7" + rmText;
      rate.setAttribute("data-tooltip", "Credit rate multiplier (" + tier + ")");
      meta.appendChild(rate);
    }

    if (model.modelId === latest.defaultModelId) {
      var badge = document.createElement("span");
      badge.className = "label-badge model-picker-item-default-badge";
      badge.textContent = "default";
      meta.appendChild(badge);
    }

    row.appendChild(meta);

    row.addEventListener("click", function () { onPickModel(model.modelId); });
    return row;
  }

  // --- Actions ---

  function onPickModel(modelId) {
    if (!modelId || modelId === latest.currentModelId) {
      picker.close();
      return;
    }
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.set_model) {
      picker.close();
      return;
    }
    // Optimistic: update the button label immediately, Python will re-push
    // authoritative state (or an error toast) shortly.
    latest.currentModelId = modelId;
    updateButtonLabel();
    renderDropdown();
    picker.close();
    window.pywebview.api.set_model(modelId).catch(function (err) {
      if (window.HvToast) window.HvToast.error("Model switch failed: " + err);
    });
  }

  // Fills the settings view's default-model select, grouped like the dropdown; hidden with no models.
  function renderDefaultSelect() {
    var row = document.getElementById("default-model-row");
    var select = document.getElementById("default-model-select");
    if (!row || !select) return;
    var models = latest.availableModels || [];
    row.hidden = !models.length;
    if (!models.length || select.disabled) return;
    select.innerHTML = "";
    var buckets = {};
    models.forEach(function (m) {
      var g = groupFor(m.modelId);
      (buckets[g] = buckets[g] || []).push(m);
    });
    GROUP_ORDER.forEach(function (g) {
      var items = buckets[g];
      if (!items || !items.length) return;
      var group = document.createElement("optgroup");
      group.label = g;
      items.forEach(function (m) {
        var opt = document.createElement("option");
        opt.value = m.modelId;
        opt.textContent = m.name || m.modelId;
        group.appendChild(opt);
      });
      select.appendChild(group);
    });
    select.value = latest.defaultModelId || "";
  }

  // Saves the picked default; the backend re-pushes __acpModels with the new defaultModelId.
  function onSetDefault() {
    var select = document.getElementById("default-model-select");
    var a = window.pywebview && window.pywebview.api;
    if (!select || !a || !a.set_default_model) return;
    var modelId = select.value;
    if (!modelId || modelId === latest.defaultModelId) return;
    var revert = function (msg) {
      if (window.HvToast) window.HvToast.error(msg);
      select.disabled = false;
      renderDefaultSelect();
    };
    select.disabled = true;
    a.set_default_model(modelId).then(function (ok) {
      if (!ok) return revert("Failed to set the default model");
      latest.defaultModelId = modelId;
      select.disabled = false;
      updateButtonLabel();
      renderDefaultSelect();
      if (window.HvToast) window.HvToast.success("Default model set to " + shortName(modelId));
    }).catch(function (err) {
      revert("Failed to set the default model: " + err);
    });
  }

  window._defaultModelRender = renderDefaultSelect;
  (function wireDefaultSelect() {
    var select = document.getElementById("default-model-select");
    if (select) select.addEventListener("change", onSetDefault);
    else document.addEventListener("DOMContentLoaded", wireDefaultSelect);
  })();

  // --- Dropdown open/close (behavior via HvDisclosure) ---

  var picker = HvDisclosure.register({
    trigger: "model-picker-btn",
    panel: "model-picker-dropdown",
    host: "model-picker",
    triggerOpenClass: "model-picker-open",
    onOpen: function () { renderDropdown(); }
  });

  function isOpen() { return picker.isOpen(); }

  window.toggleModelPicker = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    picker.toggle();
  };

  // --- Backend event handler ---

  window.__acpModels = function (data) {
    if (!data || typeof data !== "object") return;
    latest.currentModelId = data.currentModelId || latest.currentModelId;
    if (Array.isArray(data.availableModels) && data.availableModels.length) {
      latest.availableModels = data.availableModels;
    }
    // defaultModelId may be null if kiro-cli settings read failed - preserve prior value in that case.
    if (data.defaultModelId != null) latest.defaultModelId = data.defaultModelId;
    updateButtonLabel();
    if (isOpen()) renderDropdown();
    renderDefaultSelect();
  };

  // --- Initial seed ---
  // If the module mounts after Python has already pushed __acpModels for the
  // active tab (e.g. after a live-reload of the frontend), pull the latest
  // state from the bridge so the button doesn't sit on "model" placeholder.
  function seed() {
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.get_models) return;
    window.pywebview.api.get_models().then(function (state) {
      if (state) window.__acpModels(state);
    }).catch(function () { /* ignore */ });
  }

  // Wait for both DOM and pywebview bridge before seeding. The bridge attaches
  // asynchronously - the shared 00-core.js pattern is to poll for pywebview.api.
  function whenReady(fn) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", fn);
    } else {
      fn();
    }
  }

  whenReady(function () {
    updateButtonLabel();
    // Poll briefly for pywebview.api (attaches after webview ready)
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (window.pywebview && window.pywebview.api && window.pywebview.api.get_models) {
        clearInterval(iv);
        seed();
      } else if (tries > 40) {
        clearInterval(iv);
      }
    }, 250);
  });

  // Keeps the prompt text clear of the in-field model chip as its label changes width.
  whenReady(function () {
    var chip = document.getElementById("model-picker-btn");
    var wrap = chip && chip.closest(".input-wrap");
    if (!wrap || typeof ResizeObserver !== "function") return;
    new ResizeObserver(function () {
      wrap.style.setProperty("--input-model-w", chip.offsetWidth + "px");
    }).observe(chip);
  });
})();
