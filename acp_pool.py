"""
ACPClientPool - manages multiple ACPClient instances for the tabbed UI.

One pool per application lifetime. Handles tab creation, switching, closing,
and preference persistence for tab/session state.
"""

import json
import threading
import uuid

from helpers import logger, read_prefs, update_prefs
from acp_client import ACPClient


class ACPClientPool:
    """Manages multiple ACPClient instances keyed by tab ID."""

    def __init__(self, max_tabs=5):
        self._clients = {}  # {tab_id: ACPClient}
        self._max_tabs = max_tabs
        self._active_tab = None
        self._window = None
        self._lock = threading.Lock()

    def set_window(self, window):
        self._window = window
        for client in self._clients.values():
            client.set_window(window)

    @property
    def active_client(self):
        """Return the ACPClient for the active tab, or None."""
        return self._clients.get(self._active_tab)

    def get_client(self, tab_id):
        """Return ACPClient for a specific tab."""
        return self._clients.get(tab_id)

    def create_tab(self, tab_id=None, agent=None):
        """Create a new tab with its own ACPClient, run by `agent` when named. Returns tab_id."""
        with self._lock:
            if len(self._clients) >= self._max_tabs:
                logger.warning("create_tab: max tabs reached (%d)", self._max_tabs)
                if self._window:
                    self._push_js("__acpError", {"error": f"Maximum {self._max_tabs} tabs allowed"})
                return None
            if tab_id is None:
                tab_id = str(uuid.uuid4())[:8]
            client = ACPClient()
            client._tab_id = tab_id
            client._agent_name = agent or None
            client.set_window(self._window)
            self._clients[tab_id] = client
            if self._active_tab is None:
                self._active_tab = tab_id
            logger.info("create_tab: tab=%s agent=%s (total=%d)", tab_id[:6], agent or "default", len(self._clients))
            return tab_id

    def close_tab(self, tab_id):
        """Stop and remove a tab's client."""
        with self._lock:
            client = self._clients.pop(tab_id, None)
            if self._active_tab == tab_id:
                self._active_tab = next(iter(self._clients), None)
            new_active = self._active_tab
            logger.info("close_tab: tab=%s remaining=%d active=%s",
                        str(tab_id)[:6], len(self._clients),
                        str(new_active)[:6] if new_active else "-")
        # Stopping waits on process exit; keep it outside the lock so other
        # tabs can open and close meanwhile.
        if client:
            client.stop()
        return new_active

    def switch_tab(self, tab_id):
        """Set the active tab."""
        if tab_id in self._clients:
            prev = self._active_tab
            self._active_tab = tab_id
            if prev != tab_id:
                logger.info("switch_tab: %s -> %s",
                            str(prev)[:6] if prev else "-", str(tab_id)[:6])
                client = self._clients.get(tab_id)
                if client:
                    try:
                        client._push_models_event()
                        client._push_effort_event()
                        client._push_agent_event()
                        client._push_mode_event()
                    except Exception as e:
                        logger.debug("switch_tab: model/effort/agent/mode push failed: %s", e)
            return True
        logger.warning("switch_tab: unknown tab=%s", str(tab_id)[:6])
        return False

    def start_tab(self, tab_id):
        """Start the ACP process for a tab."""
        client = self._clients.get(tab_id)
        if client:
            client.start_process()

    def connect_tab(self, tab_id):
        """Initialize ACP protocol for a tab."""
        client = self._clients.get(tab_id)
        if client:
            client.connect()

    def stop_all(self):
        """Stop all clients."""
        for client in self._clients.values():
            client.stop()
        self._clients.clear()

    def get_tab_states(self):
        """Return {tab_id: state} for all tabs."""
        return {tid: c.state for tid, c in self._clients.items()}

    def get_tab_agents(self):
        """Return {tab_id: agent name or None} for all tabs."""
        return {tid: c._agent_name for tid, c in self._clients.items()}

    def _push_js(self, fn_name, data):
        """Push JS to window (pool-level messages)."""
        if not self._window:
            return
        payload = json.dumps(data).replace("\\", "\\\\").replace("`", "\\`").replace("${", "\\${")
        try:
            self._window.evaluate_js(
                f"if(window.{fn_name})window.{fn_name}(JSON.parse(`{payload}`))"
            )
        except Exception:
            pass

    # --- Tab persistence ---

    def _load_prefs(self):
        return read_prefs()

    def save_tab_state(self):
        """Persist session titles for sidebar display.

        Runs as one atomic read-modify-write so a concurrent tab thread editing
        prefs cannot clobber the titles/ownership written here.
        """
        def mutate(prefs):
            titles = prefs.get("sessionTitles", {})
            owned = set(prefs.get("ownedSessions", []))
            for client in self._clients.values():
                if client._session_id and hasattr(client, '_tab_title'):
                    titles[client._session_id] = client._tab_title
                    # Titled == user-created; keep ownership in lockstep with titles.
                    owned.add(client._session_id)
            prefs["sessionTitles"] = titles
            prefs["ownedSessions"] = sorted(owned)
            prefs.pop("tabs", None)
            prefs.pop("active_tab", None)

        update_prefs(mutate)
