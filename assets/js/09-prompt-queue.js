/* === Hyperagent: Prompt Queue === */
/* Mid-turn input: steered into the running turn when the agent supports it,
   otherwise held in a per-tab queue above the input that sends one message
   per turn end. A Stop holds the queue; the queue never leaves the page. */
(function () {
  "use strict";

  var GLYPHS = {
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    edit: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    steer: '<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
    send: '<path d="M3.714 3.048a.498.498 0 0 0-.683.627l2.843 7.627a2 2 0 0 1 0 1.396l-2.842 7.627a.498.498 0 0 0 .682.627l18-8.5a.5.5 0 0 0 0-.904z"/><path d="M6 12h16"/>',
    discard: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>'
  };

  function svg(name, className) {
    return '<svg class="' + className + '" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + GLYPHS[name] + '</svg>';
  }

  function queueOf(tabId) {
    var tab = tabs[tabId];
    if (!tab) return null;
    if (!tab.queue) tab.queue = [];
    return tab.queue;
  }

  // Shows the item in the tab's transcript and sends it to that tab's agent.
  function dispatch(tabId, item) {
    var images = item.attachments.map(function (a) { return { mimeType: a.mimeType, data: _rawBase64(a.dataUrl) }; });
    var dataUrls = item.attachments.map(function (a) { return a.dataUrl; });
    if (tabId === activeTabId) {
      appendUser(item.text, dataUrls);
      window._lastUserPrompt = item.text;
    } else {
      _withTabContext(tabId, function () { appendUser(item.text, dataUrls); });
    }
    pywebview.api.send_prompt(item.text, images, tabId);
  }

  // Cancels the tab's running turn, then sends the item once the tab is ready again.
  function interruptAndSend(tabId, item) {
    var tab = tabs[tabId];
    if (!tab) return;
    tab.queueHold = true;
    pywebview.api.cancel("interrupt", tabId);
    var attempts = 0;
    var poll = setInterval(function () {
      attempts++;
      if (!tabs[tabId]) { clearInterval(poll); return; }
      if (tabs[tabId].state === "ready") {
        clearInterval(poll);
        dispatch(tabId, item);
      } else if (attempts > 40) {
        // The cancel did not settle in ~2s; put the message back rather than lose it.
        clearInterval(poll);
        queueOf(tabId).unshift(item);
        render();
      }
    }, 50);
  }

  function canSteer(tabId) {
    var tab = tabs[tabId];
    return !!(tab && tab.steering && tab.state === "prompting");
  }

  // Closes the streaming agent message, then shows the steered message under it.
  function showSteered(tabId, item) {
    var dataUrls = item.attachments.map(function (a) { return a.dataUrl; });
    var draw = function () {
      flushStream();
      if (currentMsgEl && !currentMsgText.trim() && currentMsgEl.parentNode) currentMsgEl.parentNode.removeChild(currentMsgEl);
      currentMsgEl = null;
      currentMsgText = "";
      currentToolRow = null;
      resetThoughtStream();
      appendUser(item.text, dataUrls);
      var el = msgs.lastElementChild;
      var meta = el && el.querySelector(".msg-meta");
      if (meta) {
        el.classList.add("msg-steered");
        var tag = document.createElement("span");
        tag.className = "msg-steer-tag";
        tag.textContent = "steered";
        meta.appendChild(tag);
      }
    };
    if (tabId === activeTabId) draw();
    else _withTabContext(tabId, draw);
  }

  // Injects the item into the running turn; falls back to the queue when the agent declines.
  function steer(tabId, item) {
    if (!canSteer(tabId)) { enqueue(tabId, item); return; }
    var images = item.attachments.map(function (a) { return { mimeType: a.mimeType, data: _rawBase64(a.dataUrl) }; });
    var fallBack = function () {
      if (!tabs[tabId]) return;
      if (tabs[tabId].state === "ready") dispatch(tabId, item);
      else { queueOf(tabId).unshift(item); render(); }
    };
    Promise.resolve(pywebview.api.steer_prompt(item.text, images, tabId)).then(function (res) {
      if (res && res.outcome === "injected") showSteered(tabId, item);
      else fallBack();
    }, fallBack);
  }

  function steerItem(tabId, index) {
    var queue = queueOf(tabId);
    var item = queue && queue.splice(index, 1)[0];
    if (!item) return;
    render();
    steer(tabId, item);
  }

  function enqueue(tabId, item) {
    var queue = queueOf(tabId);
    if (!queue) return;
    queue.push(item);
    render();
  }

  // Moves an item back into the input (and its images back onto the attach strip).
  function editItem(tabId, index) {
    var queue = queueOf(tabId);
    var item = queue && queue.splice(index, 1)[0];
    if (!item) return;
    input.value = input.value.trim() ? input.value + "\n\n" + item.text : item.text;
    item.attachments.forEach(function (a) { pendingAttachments.push(a); });
    renderAttachments();
    input.dispatchEvent(new Event("input"));
    input.focus();
    render();
  }

  function sendNow(tabId, index) {
    var queue = queueOf(tabId);
    var item = queue && queue.splice(index, 1)[0];
    if (!item) return;
    render();
    if (tabs[tabId].state === "prompting") interruptAndSend(tabId, item);
    else if (tabs[tabId].state === "ready") dispatch(tabId, item);
    else { queue.unshift(item); render(); }
  }

  function discard(tabId, index) {
    var queue = queueOf(tabId);
    if (queue) queue.splice(index, 1);
    render();
  }

  function iconButton(glyph, label, testId, onClick) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "icon-button prompt-queue-btn";
    btn.setAttribute("aria-label", label);
    btn.setAttribute("data-tooltip", label);
    btn.setAttribute("data-testid", testId);
    btn.innerHTML = svg(glyph, "prompt-queue-btn-glyph");
    btn.addEventListener("click", onClick);
    return btn;
  }

  // Draws the active tab's queue above the input.
  function render() {
    var strip = document.getElementById("prompt-queue");
    if (!strip) return;
    strip.innerHTML = "";
    var tabId = activeTabId;
    var queue = (tabId && tabs[tabId] && tabs[tabId].queue) || [];
    strip.hidden = !queue.length;
    var held = !!(tabs[tabId] && tabs[tabId].queueHeld);
    queue.forEach(function (item, index) {
      var row = document.createElement("div");
      row.className = "prompt-queue-item";
      row.setAttribute("data-testid", "prompt-queue-item");
      var label = document.createElement("span");
      label.className = "prompt-queue-label";
      label.innerHTML = svg("clock", "prompt-queue-glyph");
      label.appendChild(document.createTextNode(index === 0 && held ? "Held" : "Queued"));
      var text = document.createElement("span");
      text.className = "prompt-queue-text";
      text.textContent = item.text || "(image)";
      text.title = item.text;
      row.appendChild(label);
      row.appendChild(text);
      if (item.attachments.length) {
        var imgs = document.createElement("span");
        imgs.className = "prompt-queue-meta";
        imgs.textContent = "+" + item.attachments.length + " img";
        row.appendChild(imgs);
      }
      row.appendChild(iconButton("edit", "Edit", "prompt-queue-edit", function () { editItem(tabId, index); }));
      if (canSteer(tabId)) {
        row.appendChild(iconButton("steer", "Steer into this turn", "prompt-queue-steer", function () { steerItem(tabId, index); }));
      }
      row.appendChild(iconButton("send", "Send now", "prompt-queue-send", function () { sendNow(tabId, index); }));
      row.appendChild(iconButton("discard", "Discard", "prompt-queue-discard", function () { discard(tabId, index); }));
      strip.appendChild(row);
    });
  }

  // After a turn ends, send the next queued message unless a Stop or interrupt holds the queue.
  var _innerStateChange = window.__acpStateChange;
  window.__acpStateChange = function (data) {
    var tabId = data && data._tabId;
    var prev = tabId && tabs[tabId] ? tabs[tabId].state : null;
    if (_innerStateChange) _innerStateChange(data);
    var tab = tabId && tabs[tabId];
    if (!tab || !data) return;
    if (typeof data.steering !== "undefined") tab.steering = !!data.steering;
    if (data.state === "prompting") {
      tab.queueHeld = false;
      if (tabId === activeTabId) render();
      return;
    }
    if (data.state !== "ready" || prev !== "prompting") return;
    if (tab.queueHold) {
      tab.queueHold = false;
      tab.queueHeld = !!(tab.queue && tab.queue.length);
      if (tabId === activeTabId) render();
      return;
    }
    if (tab.queue && tab.queue.length) {
      var item = tab.queue.shift();
      if (tabId === activeTabId) render();
      setTimeout(function () { if (tabs[tabId]) dispatch(tabId, item); }, 0);
    }
  };

  window.PromptQueue = {
    // Queues the input for the active tab; the caller has already cleared the input.
    enqueue: function (text, attachments) { enqueue(activeTabId, { text: text, attachments: attachments }); },
    // Steers into the active tab's turn, or queues when the agent cannot steer.
    steer: function (text, attachments) { steer(activeTabId, { text: text, attachments: attachments }); },
    interruptAndSend: function (text, attachments) { interruptAndSend(activeTabId, { text: text, attachments: attachments }); },
    // A Stop keeps the queue waiting instead of sending the next message.
    hold: function () { if (tabs[activeTabId]) tabs[activeTabId].queueHold = true; }
  };
  window._syncPromptQueue = render;
})();
