"""
HyperagentAPI - PyWebView JS bridge.

Exposes all methods callable from the frontend via `window.pywebview.api.*`.
Handles tab management, session CRUD, model switching, title generation,
theme/palette, clipboard, and semantic search.
"""

import json
import os
import re
import base64
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from helpers import (
    HYPERSPACE_ROOT,
    HYPERVISOR_DIR,
    PORTAL_ROOT,
    PREFS_FILE,
    SESSIONS_DIR,
    SKILLS_DIR,
    logger,
    _title_inflight_register,
    _title_inflight_release,
    _SKILL_CACHE,
    _SKILL_MD_PATTERN,
    AUTH_NO,
    parent_tool_use_id,
    skill_info,
    skill_name_of,
    tool_input_of,
    tool_name_of,
    prompt_key,
    update_prefs,
    read_prefs,
)
from backends import get_backend
from palette import build_palette_oklch, default_palette, resolve_theme_choice, GRADIENT_MAPS  # noqa: E402 - shared palette math + preset data from hyperkit
from acp_pool import ACPClientPool
from compaction_watch import compact_summary_heads, read_earlier_history, transcript_path
from sprite_window import sprite_enabled
import agent_definitions
import bots
import plan_usage
import session_recap
import shared_sessions
import ultracode
import workflow_live


def _image_block_to_data_url(block):
    """Reconstruct a stored image content block into a data URL for display.

    kiro-cli persists prompt images in full, as a byte array:
        {"kind": "image", "data": {"format": "png",
         "source": {"kind": "bytes", "data": [137, 80, ...]}}}

    Returns a "data:image/{format};base64,{...}" string, or None when the block
    cannot be reconstructed (missing/empty bytes, unexpected source kind). A
    None return signals the caller to fall back to a missing-media placeholder.
    """
    try:
        data = block.get("data") or {}
        fmt = data.get("format") or "png"
        source = data.get("source") or {}
        if source.get("kind") != "bytes":
            return None
        raw = source.get("data")
        if not raw:
            return None
        b64 = base64.b64encode(bytes(raw)).decode("ascii")
        return f"data:image/{fmt};base64,{b64}"
    except (TypeError, ValueError):
        return None


class HyperagentAPI:
    def __init__(self, pool):
        self._pool = pool
        self._backend = get_backend()
        self._status_sprite = None

    @property
    def _acp(self):
        """Backward compat: return active client."""
        return self._pool.active_client

    def send_prompt(self, text, images=None, tab_id=None):
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        text = (text or "").strip()
        # Send when there is text or at least one image. An image-only prompt
        # is valid - the ACP client builds an image-only content-block array.
        if client and (text or images):
            threading.Thread(
                target=client.prompt, args=(text, images), daemon=True
            ).start()

    def steer_prompt(self, text, images=None, tab_id=None):
        """Inject a message into the tab's running turn; returns {"outcome": str or None}."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        text = (text or "").strip()
        if not client or not (text or images):
            return {"outcome": None}
        return {"outcome": client.steer(text, images)}

    def cancel(self, reason=None, tab_id=None):
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if client:
            client.cancel(reason=reason)

    def new_session(self, tab_id=None):
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if client:
            threading.Thread(target=client.new_session, daemon=True).start()

    def create_tab(self, agent=None):
        """Create a new tab, spawn its process, connect it; `agent` names a custom agent to run it."""
        if agent and not self._startable_agent(agent):
            logger.warning("create_tab: agent %r is not a startable definition", agent)
            self._acp._push_js("__acpError", {"error": "Agent '%s' cannot run a tab on this backend" % agent})
            return None
        tab_id = self._pool.create_tab(agent=agent)
        if not tab_id:
            return None
        def _start():
            self._pool.start_tab(tab_id)
            self._pool.connect_tab(tab_id)
            self._pool.save_tab_state()
        threading.Thread(target=_start, daemon=True).start()
        return tab_id

    def close_tab(self, tab_id):
        """Close a tab and its process."""
        new_active = self._pool.close_tab(tab_id)
        self._pool.save_tab_state()
        return new_active

    def switch_tab(self, tab_id):
        """Switch to a different tab."""
        result = self._pool.switch_tab(tab_id)
        if result:
            self._pool.save_tab_state()
        return result

    def get_tabs(self):
        """Return list of tabs with their states."""
        states = self._pool.get_tab_states()
        agents = self._pool.get_tab_agents()
        return {
            "tabs": [{"id": tid, "state": st, "agent": agents.get(tid)} for tid, st in states.items()],
            "active": self._pool._active_tab
        }

    def open_session_in_tab(self, session_id):
        """Create a new tab and load an existing session into it."""
        logger.info("open_session_in_tab: session=%s", session_id[:8])
        for tab_id, client in self._pool._clients.items():
            if client._session_id == session_id:
                logger.warning("open_session_in_tab: session %s already in tab=%s", session_id[:8], tab_id[:6])
                self._acp._push_js("__acpError", {
                    "error": "Session already open in another tab"
                })
                return None
        tab_id = self._pool.create_tab()
        if not tab_id:
            return None
        def _start():
            self._pool.start_tab(tab_id)
            client = self._pool.get_client(tab_id)
            if client:
                client._suppress_init_ready = True
            self._pool.connect_tab(tab_id)
            if client:
                client._state = "starting"
                client._push_state()

                def on_load_result(result):
                    try:
                        if isinstance(result, dict) and "error" in result:
                            err = result["error"]
                            err_msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                            logger.error("%sopen_session_in_tab load failed: %s", client._tab_ctx(), result)
                            if self._backend.lists_sessions_over_acp:
                                # No history was shown, so the tab itself reports the failure and offers Retry.
                                client._push_js("__acpSessionLoadFailed", {"sessionId": session_id, "error": err_msg})
                            else:
                                client._push_js("__acpError", {"error": f"Failed to load session: {err_msg}"})
                        else:
                            client._set_session_id(session_id)
                            client._capture_and_push_models(result)
                            client._apply_preferred_model()
                    finally:
                        client._state = "ready"
                        client._push_state()

                if self._backend.lists_sessions_over_acp:
                    self._load_with_replay(client, session_id, on_load_result)
                    self._pool.save_tab_state()
                    return

                history = self.get_session_history(session_id)
                client._push_js("__acpSessionLoaded", {"sessionId": session_id, "messages": history})

                def on_new_done(result):
                    throwaway_id = result.get("sessionId") if isinstance(result, dict) else None
                    if throwaway_id:
                        client._owned_sessions.add(throwaway_id)
                        def on_load_and_clean(res):
                            on_load_result(res)
                            client._reap_scratch_session(throwaway_id)
                        client._request("session/load", {
                            "sessionId": session_id,
                            "cwd": str(PORTAL_ROOT).replace("\\", "/"),
                            "mcpServers": []
                        }, on_load_and_clean)
                    else:
                        client._request("session/load", {
                            "sessionId": session_id,
                            "cwd": str(PORTAL_ROOT).replace("\\", "/"),
                            "mcpServers": []
                        }, on_load_result)

                cwd = str(PORTAL_ROOT).replace("\\", "/")
                client._request("session/new", {"cwd": cwd, "mcpServers": []}, on_new_done)
            self._pool.save_tab_state()
        threading.Thread(target=_start, daemon=True).start()
        return tab_id


    def _heuristic_title(self, user_message):
        """Fallback title: verb + noun from the first sentence."""
        text = user_message.strip()
        for sep in ['\n', '. ', '? ', '! ']:
            if sep in text:
                text = text[:text.index(sep)]
                break
        for prefix in ['can you ', 'could you ', 'please ', 'i want to ', 'i need to ', "let's ", 'help me ', 'i would like to ', 'would you ']:
            if text.lower().startswith(prefix):
                text = text[len(prefix):]
                break
        _SKIP = {
            "a", "an", "the",
            "i", "we", "you",
            "just", "also", "then", "and", "but", "so",
            "to", "in", "on", "at", "for", "with", "by", "of", "from", "into",
        }
        tokens = [t for t in re.findall(r"[A-Za-z0-9']+", text) if t]
        while tokens and tokens[0].lower() in _SKIP:
            tokens = tokens[1:]
        words = tokens[:2] if tokens else []
        if words:
            title = ' '.join(w[:1].upper() + w[1:].lower() for w in words)
        else:
            title = user_message.strip()[:30]
        return title or user_message[:30]

    def _tab_state_snapshot(self):
        """DIAGNOSTIC: compact snapshot of every tab's ACP state."""
        try:
            return {
                str(tid)[:6]: getattr(c, "_state", "?")
                for tid, c in list(self._pool._clients.items())
            }
        except Exception as e:
            logger.debug("_tab_state_snapshot failed: %s", e)
            return {}

    def _ai_title(self, user_message, session_id=None):
        """Ask the agent CLI for a descriptive 2-word title. Returns None on failure."""
        snippet = user_message.strip()
        if len(snippet) > 500:
            snippet = snippet[:500] + '...'

        prompt = (
            "Summarize the following user request as a two-word title in "
            "'Verb Noun' form (imperative verb + object noun). "
            "Examples: 'Fix Migration', 'Review PR', 'Refactor Sidebar', "
            "'Debug Deploy', 'Add Endpoint'. "
            "Rules: exactly 2 words, title case, no punctuation, no quotes, "
            "no trailing period, no articles (a/an/the). "
            "Reply with ONLY the title text - no preamble, no explanation.\n\n"
            "Request: " + snippet
        )

        argv = self._backend.title_command(prompt)
        if not argv:
            logger.warning("_ai_title: no title command for backend %s, using heuristic (session=%s)",
                           self._backend.name, session_id)
            return None

        try:
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = subprocess.SW_HIDE

            tab_states = self._tab_state_snapshot()

            proc = subprocess.Popen(
                argv,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                encoding="utf-8", errors="replace",
                startupinfo=si,
                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
            )
            seq = _title_inflight_register(proc.pid, session_id, tab_states)
            logger.info(
                "_ai_title SPAWN seq=%d pid=%d session=%s tabs=%s",
                seq, proc.pid, session_id, tab_states,
            )
            _t0 = time.monotonic()
            try:
                stdout, stderr = proc.communicate(timeout=60)
            except subprocess.TimeoutExpired:
                logger.warning("_ai_title TIMEOUT seq=%d pid=%d - killing", seq, proc.pid)
                try:
                    proc.kill()
                    proc.communicate(timeout=5)
                except Exception as _ke:
                    logger.error("_ai_title: kill failed pid=%d: %s", proc.pid, _ke)
                raise
            finally:
                _rec = _title_inflight_release(proc.pid)
                logger.info(
                    "_ai_title EXIT  seq=%s pid=%d rc=%s dur=%.2fs",
                    _rec["seq"] if _rec else "?", proc.pid,
                    proc.returncode, time.monotonic() - _t0,
                )
            output = (stdout or "") + "\n" + (stderr or "")
            clean = re.sub(r'\x1b\[[0-9;]*[a-zA-Z]', '', output)
            clean = re.sub(r'\x1b\[\?[0-9;]*[a-zA-Z]', '', clean)

            _METER_MARKERS = (
                'credits:', 'tokens:', 'time:', 'cost:', 'usage:', 'plan:',
                'thinking', 'trust-all-tools', 'session id', 'model:',
            )
            _PREFIX_REJECT = ('▸', '›', '[', '#', '$', '*', '·', '|')

            def _strip_response_marker(line):
                s = line.lstrip()
                if s.startswith('> '):
                    return s[2:].strip()
                if s.startswith('>') and len(s) > 1 and s[1] != '>':
                    return s[1:].strip()
                return line

            def _looks_like_title(line):
                s = line.strip()
                if not s:
                    return False
                if s.startswith(_PREFIX_REJECT):
                    return False
                low = s.lower()
                if any(m in low for m in _METER_MARKERS):
                    return False
                if low.startswith(('info ', 'debug ', 'warn ', 'error ', '[info', '[debug', '[warn', '[error')):
                    return False
                return True

            lines = [ln for ln in clean.splitlines() if ln.strip()]

            candidate = None
            for ln in reversed(lines):
                stripped = ln.lstrip()
                if stripped.startswith('> ') or (stripped.startswith('>') and len(stripped) > 1 and stripped[1] != '>'):
                    inner = _strip_response_marker(ln)
                    if _looks_like_title(inner):
                        candidate = inner
                        break

            if not candidate:
                for ln in reversed(lines):
                    if _looks_like_title(ln):
                        candidate = ln.strip()
                        break

            if not candidate:
                logger.warning("_ai_title: no candidate line found in output (session=%s): %r", session_id, clean[:400])
                return None

            title = candidate.strip('`"\'*_ ').strip()
            title = title.rstrip('.!?,;:')
            words = title.split()
            if not words:
                return None
            if len(words) > 2:
                words = words[:2]
            _ARTICLES = {"a", "an", "the"}
            if len(words) == 2 and words[0].lower() in _ARTICLES:
                words = words[1:]
            title = ' '.join(w[:1].upper() + w[1:] for w in words if w)
            if len(title) > 40:
                title = title[:40].rstrip()
            low = title.lower()
            if any(bad in low for bad in ("error", "sorry", "cannot", "unable", "logged out")):
                logger.warning("_ai_title: rejected suspicious response (session=%s): %r", session_id, title)
                return None
            logger.info("_ai_title: generated %r for session %s", title, session_id)
            return title or None
        except subprocess.TimeoutExpired:
            logger.warning("_ai_title: kiro-cli timeout (session=%s)", session_id)
            return None
        except Exception as e:
            logger.error("_ai_title error (session=%s): %s", session_id, e)
            return None

    def generate_title(self, user_message, tab_id=None):
        """Generate a short session title from the user's first message."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if client is None:
            logger.warning("generate_title: no client for tab_id=%s", tab_id)
            return

        def _run():
            _t0 = time.monotonic()
            client._push_js("__acpTitleActivity", {
                "phase": "start",
                "label": "title",
            })
            try:
                ai = self._ai_title(user_message, session_id=client._session_id)
                title = ai or self._heuristic_title(user_message)
                source = "ai" if ai else "heuristic"

                client._push_js("__acpSessionTitle", {"title": title, "source": source})
                client._push_js("__acpTitleActivity", {
                    "phase": "done",
                    "label": "title",
                    "title": title,
                    "source": source,
                    "durationMs": int((time.monotonic() - _t0) * 1000),
                })
                client._tab_title = title
                if client._session_id:
                    def mutate(prefs, sid=client._session_id, title=title):
                        titles = prefs.get("sessionTitles", {})
                        titles[sid] = title
                        prefs["sessionTitles"] = titles
                        # A titled session is a real user session - register ownership
                        # here so the sidebar filter and startup reaper never lose it,
                        # regardless of how the session became active.
                        owned = set(prefs.get("ownedSessions", []))
                        owned.add(sid)
                        prefs["ownedSessions"] = sorted(owned)
                    update_prefs(mutate)
                self._pool.save_tab_state()
            except Exception as e:
                logger.error("generate_title error: %s", e)
                fallback = self._heuristic_title(user_message)
                client._push_js("__acpSessionTitle", {"title": fallback, "source": "heuristic"})
                client._push_js("__acpTitleActivity", {
                    "phase": "failed",
                    "label": "title",
                    "title": fallback,
                    "source": "heuristic",
                    "reason": str(e)[:200],
                    "durationMs": int((time.monotonic() - _t0) * 1000),
                })
        threading.Thread(target=_run, daemon=True).start()


    def reconnect(self, tab_id=None):
        """Reconnect a specific tab (or active tab if no tab_id given)."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if client:
            threading.Thread(target=client.start, daemon=True).start()

    def get_state(self, tab_id=None):
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        return client.state if client else "stopped"

    def toggle_fullscreen(self):
        if self._acp._window:
            self._acp._window.toggle_fullscreen()

    def launch_hypereye(self):
        """Launch HyperEye, or focus it when already running (see run_state.launch)."""
        import run_state
        return run_state.launch("hypereye", logger)

    def get_status_sprite(self):
        """Whether the status sprite tile is turned on."""
        return {"on": bool(self._status_sprite) and sprite_enabled()}

    def set_status_sprite(self, on):
        """Shows or hides the status sprite tile and remembers the choice."""
        if not self._status_sprite:
            return {"on": False}
        logger.info("status sprite: set %s", "on" if on else "off")
        return self._status_sprite.set_enabled(bool(on))

    # --- Model switcher API ---

    def set_model(self, model_id, tab_id=None):
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        return client.set_model(model_id)

    def set_effort(self, value, tab_id=None):
        """Set the effort level for a tab's session."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("set_effort: %s (tab=%s)", value, str(tab_id or self._pool._active_tab)[:6])
        return client.set_effort(value)

    def get_effort(self, tab_id=None):
        """Return {current, options, ultracode} for a tab; empty options when the agent has no effort setting."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        effort = (client._effort if client else None) or {"current": None, "options": []}
        supported = bool(client and client._backend.ultracode_keyword)
        limits = client._ultracode_limits() if client else {}
        return dict(effort, ultracode=dict(limits, supported=supported, on=bool(client and client._ultracode)))

    def set_agent(self, value, tab_id=None):
        """Swap the main-thread agent for a tab's session ("default" for the standard agent); applies from the next turn."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("set_agent: %s (tab=%s)", value, str(tab_id or self._pool._active_tab)[:6])
        return client.set_agent(value)

    def get_agent(self, tab_id=None):
        """Return {current, options, agent} for a tab; empty options when the session offers no agent choice."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        option = (client._agent_option if client else None) or {"current": None, "options": []}
        return dict(option, agent=client._agent_name if client else None)

    def set_ultracode_limits(self, mode=None, budget=None, agent_cap=None, threshold=None, tab_id=None):
        """Set a tab's ultracode mode ("once"/"stay"), token budget, agent cap, or plan-usage guard percent and save them as defaults; False when unsupported."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("set_ultracode_limits: mode=%s budget=%s agent_cap=%s threshold=%s (tab=%s)",
                    mode, budget, agent_cap, threshold, str(tab_id or self._pool._active_tab)[:6])
        return client.set_ultracode_limits(mode, budget, agent_cap, threshold)

    def answer_workflow_plan(self, tool_call_id, allow, tab_id=None):
        """Allow or reject a held Workflow launch; False when no such request is waiting."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("answer_workflow_plan: call=%s allow=%s (tab=%s)", str(tool_call_id)[:12], bool(allow),
                    str(tab_id or self._pool._active_tab)[:6])
        return client.answer_workflow_plan(tool_call_id, bool(allow))

    def answer_question(self, tool_call_id, answers, action, tab_id=None):
        """Answer a held agent question (accept/decline/cancel); False when no such question is waiting."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("answer_question: call=%s action=%s (tab=%s)", str(tool_call_id)[:12], action,
                    str(tab_id or self._pool._active_tab)[:6])
        return client.answer_question(tool_call_id, answers, action)

    def stop_workflow(self, task_id, tab_id=None):
        """Stop a running background workflow through the adapter; False when it is unknown or already stopping."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("stop_workflow: task=%s (tab=%s)", str(task_id)[:8], str(tab_id or self._pool._active_tab)[:6])
        return client.stop_async_task(task_id)

    def list_workflow_runs(self, tab_id=None):
        """Past workflow runs in this workspace's Claude Code project directory, newest first."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        project_dir = workflow_live.project_dir_for(PORTAL_ROOT, getattr(client, "_session_id", None))
        runs = workflow_live.list_runs(project_dir)
        logger.info("list_workflow_runs: %d runs in %s", len(runs), project_dir.name)
        return runs

    def open_workflow_run(self, run_dir):
        """A past workflow run as a read-only card payload (no Stop), or None when run_dir is not a run."""
        path = workflow_live.resolve_run(run_dir)
        if not path:
            logger.warning("open_workflow_run: rejected %s", str(run_dir)[:120])
            return None
        live = workflow_live.read_run(path)
        if not live:
            return None
        agents = live["agents"]
        task = {"id": "run:" + path.name, "name": workflow_live.run_name(path) or path.name, "canStop": False,
                "state": "completed" if agents and all(a["state"] == "done" for a in agents) else "stopped",
                "usage": {"totalTokens": sum(a.get("tokens") or 0 for a in agents),
                          "toolUses": sum(a.get("toolCalls") or 0 for a in agents),
                          "durationMs": max((a.get("durationMs") or 0 for a in agents), default=None)}}
        for agent in agents:
            agent["state"] = "done" if agent["state"] == "done" else "stopped"
        logger.info("open_workflow_run: %s (%d agents)", path.name, len(agents))
        return dict(ultracode.card_state(task, None, live), readOnly=True)

    def set_ultracode(self, on, tab_id=None):
        """Turn ultracode on or off for a tab; False when the backend has no such mode."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return False
        logger.info("set_ultracode: %s (tab=%s)", on, str(tab_id or self._pool._active_tab)[:6])
        return client.set_ultracode(on)

    def set_default_model(self, model_id):
        """Write model_id as the agent's global default model.

        Also makes it the remembered model, so new sessions open on it instead
        of on whichever model was last picked in a tab.
        """
        if not self._backend.write_default_model(model_id):
            logger.warning("set_default_model: %s rejected %s", self._backend.name, model_id)
            return False
        update_prefs(lambda prefs: prefs.__setitem__(self._backend.model_pref_key, model_id))
        logger.info("set_default_model: %s (%s)", model_id, self._backend.name)
        for tab_id, client in list(self._pool._clients.items()):
            try:
                client._push_models_event()
            except Exception as e:
                logger.debug("push_models_event on tab %s failed: %s", tab_id, e)
        return True

    def get_models(self, tab_id=None):
        """Return the current model state for a tab."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        if not client:
            return None
        rates = self._backend.model_rates()
        enriched = []
        for m in (client._available_models or []):
            mid = m.get("modelId") if isinstance(m, dict) else None
            if mid and mid in rates:
                m2 = dict(m); m2["rateMultiplier"] = rates[mid]
                enriched.append(m2)
            else:
                enriched.append(m)
        return {
            "currentModelId": client._current_model_id,
            "availableModels": enriched,
            "defaultModelId": self._backend.read_default_model(),
        }

    def get_commands(self, tab_id=None):
        """Slash commands the agent advertised for a tab: [{name, description, hint}]."""
        client = self._pool.get_client(tab_id) if tab_id else self._pool.active_client
        return list(client._commands) if client else []

    # --- Agent backend selection ---

    _BACKEND_DESCRIPTIONS = {
        "kiro": "kiro-cli ACP agent (hyperspace agent config)",
        "claude-code": "Claude Code via the claude-agent-acp adapter",
    }

    def get_backend_info(self):
        """Active backend, the saved preference, and the selectable options."""
        from backends import DEFAULT_BACKEND, REGISTRY
        selected = read_prefs().get("backend") or DEFAULT_BACKEND
        return {
            "active": self._backend.name,
            "activeName": self._backend.display_name,
            "selected": selected if selected in REGISTRY else DEFAULT_BACKEND,
            "options": [
                {"id": name, "name": cls.display_name,
                 "description": self._BACKEND_DESCRIPTIONS.get(name, "")}
                for name, cls in REGISTRY.items()
            ],
        }

    def set_backend(self, backend_id):
        """Persist the backend preference; it applies on the next app start."""
        from backends import REGISTRY
        if backend_id not in REGISTRY:
            logger.warning("set_backend: unknown backend %r", backend_id)
            return {"ok": False, "error": "Unknown backend: %s" % backend_id}
        update_prefs(lambda prefs: prefs.__setitem__("backend", backend_id))
        logger.info("set_backend: preference saved: %s (active: %s)", backend_id, self._backend.name)
        return {"ok": True, "restartRequired": backend_id != self._backend.name}

    def restart_app(self):
        """Close the window; main() relaunches Hyperagent after cleanup."""
        logger.info("restart_app: restart requested (backend switch)")
        self.restart_requested = True
        window = self._pool._window
        if window is None:
            return False
        threading.Thread(target=window.destroy, daemon=True).start()
        return True

    def get_changelog(self, version=None):
        """Return parsed changelog for an agent version, or None.

        If no version is passed, resolves the current CLI version so the badge
        can request its own release notes. Opening the changelog counts as
        seeing it, so the resolved version is recorded as acknowledged - this
        clears the badge's "what's new" cue on the next ready transition.
        """
        if not version:
            version = self._backend.version()
        if not version:
            return None
        self._mark_changelog_seen(version)
        return self._backend.changelog(version)

    def get_pending_changelog(self):
        """Return one merged changelog block for releases newer than the
        installed version, or None when up to date or unsupported."""
        return self._backend.pending_changelog()

    _ARCHIVE_SOURCES = ("claude-code", "kiro")

    def get_changelog_archive(self, source=None, refresh=False):
        """Every known release for one agent, newest-first, for the Releases tab.

        Returns {ok, source, versions, installed, latest}; installed and latest are
        set only for the active backend. Claude Code notes come from the upstream
        changelog (refresh forces a refetch); kiro notes from the persistent archive.
        """
        from helpers import capture_changelog_cache, get_claude_changelog_blocks, load_changelog_cache
        source = source or self._backend.name
        if source not in self._ARCHIVE_SOURCES:
            return {"ok": False, "error": "Unknown source: %s" % source}
        try:
            if source == "claude-code":
                versions = get_claude_changelog_blocks(force=bool(refresh))
            else:
                if refresh or not load_changelog_cache():
                    capture_changelog_cache()
                versions = load_changelog_cache()
            active = source == self._backend.name
            return {
                "ok": True,
                "source": source,
                "versions": versions,
                "installed": self._backend.version() if active else None,
                "latest": self._backend.latest_version() if active else None,
            }
        except Exception as e:
            logger.warning("get_changelog_archive(%s) failed: %s", source, e)
            return {"ok": False, "error": str(e)}

    def get_release_state(self):
        """Return the update-flow state ({active, runtime, candidate,
        candidateRuntime, test}), or None when the agent has no in-app update."""
        return self._backend.release_state()

    def test_release(self):
        """Install the candidate release beside the active one and smoke-test
        it. Blocks for minutes; returns the saved {version, ok, checks, at}."""
        logger.info("test_release: started")
        return self._backend.test_release()

    def install_release(self):
        """Switch to the tested candidate release; tabs pick it up on Reconnect."""
        logger.info("install_release: started")
        return self._backend.install_release()

    def _mark_changelog_seen(self, version):
        """Persist the acknowledged changelog version to preferences."""
        try:
            # Skip the write entirely if already current (avoids lock contention).
            if read_prefs().get("changelogSeenVersion") == version:
                return

            def mutate(prefs, version=version):
                prefs["changelogSeenVersion"] = version
            update_prefs(mutate)
        except Exception as e:
            logger.debug("_mark_changelog_seen failed: %s", e)

    def debug_log(self, message):
        """Route a JS-side trace into the hyperagent log."""
        try:
            logger.info("JS: %s", message)
        except Exception:
            pass
        return True

    def copy_to_clipboard(self, text):
        """Write text to the system clipboard via Windows clip.exe."""
        logger.debug("copy_to_clipboard: invoked (%d chars)", len(text) if text else 0)
        try:
            process = subprocess.Popen(
                ["clip"],
                stdin=subprocess.PIPE,
            )
            process.communicate(input=text.encode("utf-16le"))
            if process.returncode != 0:
                logger.warning("clipboard write failed: clip.exe exited %d", process.returncode)
                return False
            logger.debug("clipboard write: %d chars", len(text))
            return True
        except Exception as e:
            logger.warning("clipboard write failed: %s", e)
            return False

    def open_external(self, url):
        """Open an http(s) URL in the system default browser."""
        if not isinstance(url, str) or not re.match(r"^https?://", url, re.I):
            logger.warning("open_external: rejected non-http url")
            return False
        try:
            import webbrowser
            logger.info("open_external: %s", url)
            return bool(webbrowser.open(url))
        except Exception as e:
            logger.warning("open_external failed: %s", e)
            return False

    def get_plan_usage(self, auto=False):
        """Return plan usage for the plan chip.

        Backends with usage_via_session pull it by running /usage on a hidden
        session (plan_usage.py). Otherwise the agent's usage command runs and
        the parser below reads kiro-cli's /usage output format; that shell-out
        only runs on a manual refresh, so `auto` (the app-start pull) skips it.
        Agents with neither return the newest plan-usage report any tab has
        received (`rateLimit`), or ok=False when none has arrived yet.
        """
        if self._backend.usage_via_session:
            logger.info("get_plan_usage: pulling via /usage (auto=%s)", bool(auto))
            return plan_usage.get_plan_usage(self._backend)
        if auto:
            return {"ok": False, "skipped": True}
        argv = self._backend.usage_command()
        if not argv:
            reports = [c._rate_limit for c in self._pool._clients.values()
                       if getattr(c, "_rate_limit", None)]
            if reports:
                return {"ok": True, "rateLimit": max(reports, key=lambda r: r.get("receivedAt") or 0)}
            return {"ok": False, "error": "No usage report from %s yet" % self._backend.display_name}

        try:
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = subprocess.SW_HIDE
            result = subprocess.run(
                argv,
                capture_output=True, text=True, timeout=20,
                startupinfo=si,
                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
            )
            output = (result.stdout or "") + (result.stderr or "")
            clean = re.sub(r'\x1b\[[0-9;]*[a-zA-Z]', '', output)
            clean = re.sub(r'\x1b\[\?[0-9;]*[a-zA-Z]', '', clean)

            logger.debug(f"plan_usage raw: {repr(clean[:300])}")

            credits_match = re.search(r'\((\d+(?:\.\d+)?)\s+of\s+(\d+(?:\.\d+)?)\s+covered', clean)
            if credits_match:
                used = float(credits_match.group(1))
                total = float(credits_match.group(2))
                used_pct = int((used / total) * 100) if total > 0 else 0
                reset_match = re.search(r'resets?\s+on\s+([\d-]+)', clean)
                reset_str = reset_match.group(1) if reset_match else ""
                at_cap = (used >= total) and ("covered in plan" in clean)
                detail = f"{used:.1f} / {total:.0f} credits"
                if reset_str:
                    detail += f" | resets {reset_str}"
                if at_cap:
                    detail += " | at or over plan limit"
                # kiro-cli's /usage now reports the true used value even when it
                # exceeds the plan total, so the raw number carries the overage
                # itself - no "+" marker needed to signal at-or-over-plan.
                used_str = f"{used:.1f}" if used != int(used) else str(int(used))
                total_str = str(int(total))
                return {"ok": True, "used_pct": used_pct, "used": used_str, "total": total_str, "detail": detail, "at_cap": at_cap}

            pct_match = re.search(r'(\d+)%', clean)
            if pct_match:
                used_pct = int(pct_match.group(1))
                detail = clean.strip().replace('\n', ' | ')[:200]
                return {"ok": True, "used_pct": used_pct, "detail": detail}

            return {"ok": False, "error": "Could not parse usage output"}
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "Timed out"}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def get_recent_logs(self, lines=40):
        """Read the last N lines from hyperagent.log and bridge.log."""
        logs_dir = HYPERSPACE_ROOT / ".logs"
        results = []
        for name in ("hyperagent.log", "bridge.log"):
            log_file = logs_dir / name
            if not log_file.exists():
                continue
            try:
                with open(log_file, "r", encoding="utf-8", errors="replace") as f:
                    all_lines = f.readlines()
                tail = all_lines[-lines:] if len(all_lines) > lines else all_lines
                results.append({
                    "file": name,
                    "lines": [ln.rstrip("\n") for ln in tail],
                })
            except Exception as e:
                results.append({"file": name, "lines": [f"[read error: {e}]"]})
        logger.info("get_recent_logs: returned %d files", len(results))
        return results

    def semantic_search(self, query, top_k=5):
        """Search hyperspace by meaning - direct call to the RAG engine."""
        try:
            import sys
            hypervisor_dir = str(HYPERSPACE_ROOT / ".hypervisor")
            if hypervisor_dir not in sys.path:
                sys.path.insert(0, hypervisor_dir)
            from hv_mcp.rag import get_rag
            rag = get_rag()
            rag.reindex_changed()
            return rag.search(query=query, top_k=top_k)
        except Exception as e:
            logger.error("semantic_search bridge failed: %s", e)
            return []

    def get_accent(self):
        """Read theme from hypervisor's preferences.json and return full palette."""
        prefs_file = HYPERVISOR_DIR / "preferences.json"
        try:
            data = json.loads(prefs_file.read_text(encoding="utf-8"))
        except Exception:
            data = {}
        try:
            light_mode = data.get("hypervisor-light-mode", "0") == "1"
            theme_mode, gradient_map = resolve_theme_choice(data)

            if theme_mode == "preset" and gradient_map:
                preset = GRADIENT_MAPS.get(gradient_map)
                if not preset:
                    preset = data.get("userGradientMaps", {}).get(gradient_map)
                if preset:
                    return {
                        "accent": preset["accent"],
                        "warm": preset["warm"],
                        "cool": preset["cool"],
                        "comp": preset["comp"],
                        "semantics": preset.get("semantics"),
                        "ramp": preset.get("ramp"),
                        "mode": "preset",
                        "gradientMap": gradient_map,
                        "lightMode": light_mode,
                    }

            accent = data.get("hypervisor-accent") or default_palette()["accent"]
            mode = data.get("hypervisor-palette-mode", "split")
        except Exception:
            accent, mode, light_mode = default_palette()["accent"], "split", False
        palette = build_palette_oklch(accent, mode)
        palette["mode"] = "custom"
        palette["lightMode"] = light_mode
        return palette

    def get_steering(self):
        """Scan .kiro/steering/ and return list of files with their inclusion mode."""
        steering_dir = PORTAL_ROOT / ".kiro" / "steering"
        if not steering_dir.exists():
            return []
        files = []
        for f in sorted(steering_dir.glob("*.md")):
            try:
                text = f.read_text(encoding="utf-8")[:500]
                inclusion = "manual"
                if text.startswith("---"):
                    end = text.index("---", 3)
                    front = text[3:end]
                    for line in front.strip().splitlines():
                        if line.startswith("inclusion:"):
                            inclusion = line.split(":", 1)[1].strip()
                files.append({"name": f.stem, "inclusion": inclusion})
            except Exception:
                continue
        return files

    def _is_session_locked(self, session_id):
        """Check if a session lock file is held by a running process (Windows)."""
        try:
            lock_file = SESSIONS_DIR / f"{session_id}.lock"
            if not lock_file.exists():
                return False
            data = json.loads(lock_file.read_text(encoding="utf-8"))
            pid = int(data.get("pid", 0))
            if pid == 0:
                return False
            if pid in self._get_own_kiro_pids():
                return False
            import ctypes
            kernel32 = ctypes.windll.kernel32
            SYNCHRONIZE = 0x00100000
            handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
            if handle:
                kernel32.CloseHandle(handle)
                return True
            return False
        except Exception:
            return False

    def _get_own_kiro_pids(self):
        """Get PIDs of all kiro-cli processes owned by any tab in our pool."""
        pids = set()
        try:
            sessions_dir = SESSIONS_DIR
            sessions_to_check = set()
            for client in self._pool._clients.values():
                sessions_to_check.update(client._owned_sessions)
                if client._session_id:
                    sessions_to_check.add(client._session_id)
            for sid in sessions_to_check:
                lock_file = sessions_dir / f"{sid}.lock"
                if lock_file.exists():
                    data = json.loads(lock_file.read_text(encoding="utf-8"))
                    pid = int(data.get("pid", 0))
                    if pid:
                        pids.add(pid)
        except Exception:
            pass
        return pids

    def list_sessions(self):
        """List sessions by reading metadata directly from the filesystem.

        Visibility is derived from kiro-cli's own session metadata (parent link
        + transcript content), not from preferences.json ownership - the prefs
        mirror is subject to cross-process write races that drop real sessions.
        Subagent children and empty scratch sessions are excluded; the active
        session and explicitly-owned sessions always show.
        """
        if self._backend.check_auth() is AUTH_NO:
            return {"sessions": [], "active": None, "auth_required": True,
                    "auth_hint": self._backend.auth_error_hint}
        if self._backend.lists_sessions_over_acp:
            return self._list_sessions_acp()
        try:
            sessions_dir = SESSIONS_DIR
            if not sessions_dir.exists():
                return {"sessions": [], "active": self._acp._session_id}
            project_cwd = self._norm_cwd(PORTAL_ROOT)
            prefs = self._acp._load_prefs()
            # preferences.json is an unreliable ownership source: every tab runs
            # in its own process and each does an unlocked read-modify-write of
            # this one file, so concurrent registrations clobber each other and
            # real sessions silently fall out of the set. Rather than gate the
            # sidebar on that fragile mirror, derive visibility from kiro-cli's
            # own session metadata, which every session carries durably:
            #   - parent_session_id present  -> spawned by the subagent tool,
            #     an automation child; never a tab the user opened.
            #   - zero conversation turns AND empty transcript -> scratch session
            #     (created and discarded by the session-load protocol).
            # A session that has no parent and holds real content is a user tab,
            # regardless of whether its ownership write survived the race.
            # ownedSessions/sessionTitles are still honored as an *additive*
            # override so an explicitly registered session can never be hidden.
            owned = set(prefs.get("ownedSessions", []))
            owned |= set(prefs.get("sessionTitles", {}).keys())
            owned |= set(prefs.get("pinnedSessions", []))
            active_sid = self._acp._session_id
            sessions = []
            now = datetime.now(timezone.utc)
            for meta_file in sessions_dir.glob("*.json"):
                try:
                    data = json.loads(meta_file.read_text(encoding="utf-8"))
                except (json.JSONDecodeError, OSError):
                    continue
                if self._norm_cwd(data.get("cwd", "")) != project_cwd:
                    continue
                sid = meta_file.stem
                jsonl_file = sessions_dir / f"{sid}.jsonl"
                msg_count = 0
                if jsonl_file.exists():
                    try:
                        with open(jsonl_file, "r", encoding="utf-8") as f:
                            msg_count = sum(1 for _ in f)
                    except OSError:
                        pass
                # Visibility predicate. The currently active session and any
                # explicitly-owned session always show; otherwise apply the
                # metadata-derived rule.
                if sid != active_sid and sid not in owned:
                    if data.get("parent_session_id"):
                        continue  # subagent/automation child
                    if msg_count == 0:
                        continue  # empty scratch session
                title = data.get("title", "(no title)") or "(no title)"
                if len(title) > 40:
                    title = title[:40].rstrip() + "..."
                updated = data.get("updated_at") or data.get("created_at", "")
                age = self._relative_age(updated, now)
                sessions.append({
                    "id": sid, "age": age,
                    "title": title, "msgs": f"{msg_count} msgs",
                    "locked": self._is_session_locked(sid),
                    "updated": updated,
                })
            sessions.sort(key=lambda s: s.get("updated", ""), reverse=True)
            saved_titles = prefs.get("sessionTitles", {})
            for s in sessions:
                if s["id"] in saved_titles:
                    s["title"] = saved_titles[s["id"]]
            self._apply_pins(sessions, prefs)
            return {"sessions": sessions, "active": self._acp._session_id}
        except Exception as e:
            logger.error(f"list_sessions error: {e}")
            return {"sessions": [], "active": None}

    def _rpc_client(self):
        """A connected ACP client for session-management requests, preferring
        the active tab."""
        clients = [self._pool.active_client] + list(self._pool._clients.values())
        for client in clients:
            if client is not None and client._sockfile and client._state in ("ready", "prompting"):
                return client
        return None

    def _list_sessions_acp(self):
        """Sidebar list from the agent's ACP session/list, scoped to this workspace."""
        client = self._rpc_client()
        if client is None:
            return {"sessions": [], "active": self._acp._session_id}
        project_cwd = self._norm_cwd(PORTAL_ROOT)
        prefs = self._acp._load_prefs()
        saved_titles = prefs.get("sessionTitles", {})
        open_ids = {c._session_id for c in self._pool._clients.values() if c._session_id}
        now = datetime.now(timezone.utc)
        sessions, cursor = [], None
        # Bounded paging: the sidebar only needs recent history.
        for _ in range(4):
            params = {"cwd": str(PORTAL_ROOT).replace("\\", "/")}
            if cursor:
                params["cursor"] = cursor
            result = client.request_sync("session/list", params, timeout=15)
            if not isinstance(result, dict) or "error" in result:
                logger.warning("list_sessions(acp): session/list failed: %s", result)
                break
            for entry in result.get("sessions") or []:
                sid = entry.get("sessionId")
                if not sid or self._norm_cwd(entry.get("cwd", "")) != project_cwd:
                    continue
                title = saved_titles.get(sid) or entry.get("title") or "(no title)"
                if len(title) > 40:
                    title = title[:40].rstrip() + "..."
                updated = entry.get("updatedAt") or ""
                sessions.append({
                    "id": sid, "age": self._relative_age(updated, now),
                    "title": title, "msgs": "",
                    # A session open in another tab cannot be loaded twice.
                    "locked": sid in open_ids and sid != self._acp._session_id,
                    "updated": updated,
                })
            cursor = result.get("nextCursor")
            if not cursor:
                break
        sessions.sort(key=lambda s: s.get("updated", ""), reverse=True)
        self._apply_pins(sessions, prefs)
        return {"sessions": sessions, "active": self._acp._session_id}

    @staticmethod
    def _apply_pins(sessions, prefs):
        """Flag pinned sessions and move them to the top, keeping recency order within each group."""
        pinned = set(prefs.get("pinnedSessions", []))
        for s in sessions:
            s["pinned"] = s["id"] in pinned
        sessions.sort(key=lambda s: not s["pinned"])

    def pin_session(self, session_id, pinned):
        """Pin or unpin a saved session; pinned sessions list first in the sidebar."""
        if not session_id:
            return False
        def mutate(prefs, sid=session_id, pinned=bool(pinned)):
            pins = set(prefs.get("pinnedSessions", []))
            if pinned:
                pins.add(sid)
            else:
                pins.discard(sid)
            prefs["pinnedSessions"] = sorted(pins)
        try:
            update_prefs(mutate)
        except Exception as e:
            logger.error("pin_session error: %s", e)
            return False
        logger.info("pin_session: %s pinned=%s", session_id[:8], bool(pinned))
        return True

    # --- Sidebar views: recap, agents, shared sessions, artifacts ---

    _SIDEBAR_VIEWS = ("sessions", "agents", "workflows", "artifacts")
    _SESSION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{3,80}$")
    CLAUDE_ARTIFACTS_URL = "https://claude.ai/code/artifacts"

    def get_sidebar_view(self):
        """The sidebar view shown last, so the app reopens on it."""
        view = read_prefs().get("sidebarView")
        return view if view in self._SIDEBAR_VIEWS else "sessions"

    def set_sidebar_view(self, view):
        """Remember the open sidebar view; False for an unknown view."""
        if view not in self._SIDEBAR_VIEWS:
            return False
        try:
            update_prefs(lambda prefs: prefs.__setitem__("sidebarView", view))
        except Exception as e:
            logger.warning("set_sidebar_view failed: %s", e)
            return False
        return True

    def _transcript_file(self, session_id):
        """(path, kind) of a saved session's transcript for the active backend, or (None, None)."""
        if not isinstance(session_id, str) or not self._SESSION_ID.match(session_id):
            return None, None
        if self._backend.lists_sessions_over_acp:
            return transcript_path(session_id, PORTAL_ROOT), "claude"
        return SESSIONS_DIR / f"{session_id}.jsonl", "kiro"

    def get_session_recap(self, session_id):
        """First prompt, last reply, turns, span, branch, and the skills, workflows, and files a session touched."""
        path, kind = self._transcript_file(session_id)
        if not path:
            return None
        try:
            recap = session_recap.recap_for(path, kind, PORTAL_ROOT)
        except Exception as e:
            logger.warning("get_session_recap %s failed: %s", session_id[:8], e)
            return None
        if recap is None:
            logger.info("get_session_recap: no transcript for %s", session_id[:8])
        return recap

    def list_session_outputs(self, limit=20):
        """Files each recent saved session wrote or edited, newest session first; sessions with none are left out."""
        listing = self.list_sessions()
        outputs = []
        for s in (listing.get("sessions") or [])[:max(1, min(int(limit or 20), 50))]:
            recap = self.get_session_recap(s["id"])
            if recap and recap["files"]:
                outputs.append({"id": s["id"], "title": s["title"], "age": s["age"],
                                "updated": s.get("updated", ""), "files": recap["files"]})
        logger.info("list_session_outputs: %d sessions with files", len(outputs))
        return outputs

    def list_agent_definitions(self):
        """Custom agent definitions from the workspace and user folders, both backends."""
        found = agent_definitions.list_definitions(PORTAL_ROOT)
        for d in found:
            d["startable"] = d["backend"] == self._backend.tab_agent_backend
        logger.info("list_agent_definitions: %d found", len(found))
        return found

    def list_bots(self):
        """Goal docs that name a custom agent, active first, each with an `unavailable` reason."""
        found = bots.list_bots(HYPERSPACE_ROOT / "goals", agent_definitions.list_definitions(PORTAL_ROOT),
                               self._backend.tab_agent_backend)
        logger.info("list_bots: %d found", len(found))
        return found

    def open_bot(self, goal_slug, skip_approval=False):
        """What the frontend needs to open a bot's tab: {agent, title, prompt, skipApproval}, or {error}.

        skip_approval adds the pre-approved drafts line to the first prompt."""
        if not bots.valid_slug(goal_slug):
            logger.warning("open_bot: bad goal slug %r", goal_slug)
            return {"error": "Unknown goal"}
        bot = next((b for b in self.list_bots() if b["slug"] == goal_slug), None)
        error = "No bot goal named %s" % goal_slug if bot is None else bot["unavailable"]
        if error:
            logger.warning("open_bot: %s", error)
            if self._acp:
                self._acp._push_js("__acpError", {"error": error})
            return {"error": error}
        skip = skip_approval is True
        logger.info("open_bot: goal=%s agent=%s skip_approval=%s", goal_slug, bot["agent"], skip)
        return {"agent": bot["agent"], "title": bot["title"], "skipApproval": skip,
                "prompt": bots.first_prompt(bot, PORTAL_ROOT, skip_approval=skip)}

    def _startable_agent(self, name):
        """True when a definition the active backend can run as a tab's main agent has this name."""
        wanted = self._backend.tab_agent_backend
        return bool(wanted) and any(d["name"] == name and d["backend"] == wanted
                                    for d in agent_definitions.list_definitions(PORTAL_ROOT))

    def _dialog(self, kind, **kwargs):
        import webview
        window = self._pool._window
        if window is None:
            return None
        result = window.create_file_dialog(kind, **kwargs)
        # Open dialogs return a sequence; save dialogs a bare string.
        if isinstance(result, (list, tuple)):
            result = result[0] if result else None
        return result or None

    def export_session(self, session_id):
        """Save a session as a shared session file the Operator picks a place for; {ok, path} or {ok: False, error}."""
        import getpass
        import webview
        path, _ = self._transcript_file(session_id)
        if not path or not path.exists():
            return {"ok": False, "error": "No transcript found for this session"}
        title = read_prefs().get("sessionTitles", {}).get(session_id, "")
        meta_file = None if self._backend.lists_sessions_over_acp else SESSIONS_DIR / f"{session_id}.json"
        try:
            if not title and meta_file and meta_file.exists():
                title = json.loads(meta_file.read_text(encoding="utf-8")).get("title") or ""
            share = shared_sessions.build_share(session_id, self._backend.name, title, getpass.getuser(),
                                                path, meta_file)
        except (OSError, ValueError) as e:
            logger.warning("export_session %s failed: %s", session_id[:8], e)
            return {"ok": False, "error": str(e)}
        stem = re.sub(r"[^A-Za-z0-9-]+", "-", title or session_id[:8]).strip("-")[:48] or session_id[:8]
        target = self._dialog(webview.SAVE_DIALOG, save_filename=stem + shared_sessions.FILE_SUFFIX)
        if not target:
            return {"ok": False, "cancelled": True}
        try:
            Path(target).write_text(json.dumps(share), encoding="utf-8")
        except OSError as e:
            logger.warning("export_session write failed: %s", e)
            return {"ok": False, "error": str(e)}
        logger.info("export_session: %s -> %s", session_id[:8], target)
        return {"ok": True, "path": str(target)}

    def import_shared_session(self):
        """Pick a shared session file and install it for this backend; {ok, sessionId, title, sender} or an error."""
        import webview
        source = self._dialog(webview.OPEN_DIALOG, file_types=("Shared session (*.json)", "All files (*.*)"))
        if not source:
            return {"ok": False, "cancelled": True}
        try:
            share = shared_sessions.parse_share(Path(source).read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            logger.warning("import_shared_session: %s rejected: %s", source, e)
            return {"ok": False, "error": "Not a usable shared session: %s" % e}
        if share["backend"] != self._backend.name:
            return {"ok": False, "error": "Shared from %s; switch the agent backend to open it." % share["backend"]}
        cwd = str(PORTAL_ROOT)
        try:
            if self._backend.lists_sessions_over_acp:
                session_id = shared_sessions.install_claude(share, cwd, lambda sid: transcript_path(sid, PORTAL_ROOT))
            else:
                session_id = shared_sessions.install_kiro(share, cwd, SESSIONS_DIR)
        except OSError as e:
            logger.error("import_shared_session install failed: %s", e)
            return {"ok": False, "error": str(e)}
        entry = {"sessionId": session_id, "title": share.get("title") or "(no title)",
                 "sender": share.get("sender") or "unknown", "backend": share["backend"],
                 "exported": share.get("exported") or "",
                 "imported": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}

        def mutate(prefs, entry=entry):
            shared = [s for s in prefs.get("sharedSessions", []) if s.get("sessionId") != entry["sessionId"]]
            prefs["sharedSessions"] = [entry] + shared[:49]
            prefs.setdefault("sessionTitles", {})[entry["sessionId"]] = entry["title"]
        try:
            update_prefs(mutate)
        except Exception as e:
            logger.warning("import_shared_session: share list not saved: %s", e)
        logger.info("import_shared_session: %s from %s", session_id[:8], entry["sender"])
        return dict(entry, ok=True)

    def list_shared_sessions(self):
        """Shared sessions imported here for the active backend, newest first."""
        return [s for s in read_prefs().get("sharedSessions", []) if s.get("backend") == self._backend.name]

    def list_claude_artifacts(self):
        """Whether Claude artifacts can be listed here; when not, the reason and the gallery URL to open."""
        result = {"available": False, "galleryUrl": self.CLAUDE_ARTIFACTS_URL, "commandAdvertised": False}
        if not self._backend.lists_sessions_over_acp:
            result["reason"] = "Claude artifacts belong to a claude.ai account; the Kiro backend has no access to them."
            return result
        client = self._rpc_client()
        if client is None:
            result["reason"] = "No connected Claude Code tab to ask yet."
            return result
        names = {str(c.get("name") or "").lstrip("/").lower() for c in client._commands}
        result["commandAdvertised"] = "artifacts" in names
        if result["commandAdvertised"]:
            result["reason"] = ("The agent offers /artifacts, but it answers in chat rather than as data. "
                                "Run it in a tab, or open the gallery.")
        else:
            result["reason"] = ("The Claude Code connection does not offer /artifacts, and claude.ai has no "
                                "per-user artifacts API. The gallery lists the artifacts you own.")
        logger.info("list_claude_artifacts: /artifacts advertised=%s", result["commandAdvertised"])
        return result

    @staticmethod
    def _merge_turn_ends(messages, session_id):
        """Insert saved turn-end records after the turn whose user prompt they match."""
        records = list((read_prefs().get("turnEnds") or {}).get(session_id) or [])
        if not records:
            return messages
        out, pending = [], None

        def flush():
            nonlocal pending
            if pending is not None:
                out.append({"role": "turnend", "data": pending["data"]})
                pending = None

        for m in messages:
            if m.get("role") == "user":
                flush()
                key = prompt_key(m.get("text"))
                for i, r in enumerate(records):
                    if r.get("key") == key:
                        pending = records.pop(i)
                        break
            out.append(m)
        flush()
        return out

    @staticmethod
    def _replay_to_messages(updates):
        """Convert session/load replay notifications into history messages."""
        messages = []
        tools = {}  # toolCallId -> its tool message, so later updates can refine it
        for update in updates or []:
            kind = update.get("sessionUpdate")
            content = update.get("content") if isinstance(update.get("content"), dict) else {}
            if kind in ("user_message_chunk", "agent_message_chunk", "agent_thought_chunk"):
                role = {"user_message_chunk": "user", "agent_message_chunk": "agent"}.get(kind, "thought")
                # Subagent output is shown in the thought element, not the main transcript.
                if role == "agent" and parent_tool_use_id(update):
                    role = "thought"
                text = content.get("text", "") if content.get("type", "text") == "text" else ""
                if not text:
                    continue
                if messages and messages[-1].get("role") == role and "text" in messages[-1]:
                    messages[-1]["text"] += text
                else:
                    messages.append({"role": role, "text": text, "ts": None})
            elif kind == "tool_call":
                tool_id = update.get("toolCallId", "")
                if tool_name_of(update) == "Skill" or skill_name_of(update):
                    info = skill_info(skill_name_of(update) or "skill")
                    msg = {"role": "skill", "name": info.get("name", "skill"),
                           "description": info.get("description", "")}
                    tools[tool_id] = msg
                    messages.append(msg)
                    continue
                msg = {"role": "tool", "name": update.get("title") or tool_name_of(update) or "tool",
                       "tool": tool_name_of(update),
                       "toolUseId": tool_id, "status": update.get("status") or "completed",
                       "input": tool_input_of(update) or None, "output": None}
                tools[tool_id] = msg
                messages.append(msg)
            elif kind == "tool_call_update" and update.get("toolCallId", "") in tools:
                msg = tools[update["toolCallId"]]
                if msg["role"] == "skill":
                    if skill_name_of(update):
                        info = skill_info(skill_name_of(update))
                        msg.update(name=info.get("name"), description=info.get("description", ""))
                    continue
                if update.get("title"):
                    msg["name"] = update["title"]
                if update.get("status"):
                    msg["status"] = update["status"]
                if tool_input_of(update):
                    msg["input"] = tool_input_of(update)
                output = HyperagentAPI._tool_output_text(update)
                if output:
                    msg["output"] = output
        for msg in messages:
            if "text" in msg:
                msg["text"] = msg["text"].strip()
        return [m for m in messages if m.get("role") not in ("user", "agent") or m.get("text")]

    @staticmethod
    def _tool_output_text(update):
        """Readable output of a tool_call_update: rawOutput, else its text content blocks."""
        raw = update.get("rawOutput")
        if isinstance(raw, str):
            return raw
        if isinstance(raw, list):
            texts = [part.get("text", "") for part in raw if isinstance(part, dict) and part.get("type") == "text"]
            if any(texts):
                return "\n".join(texts)
        texts = []
        for item in update.get("content") or []:
            inner = item.get("content") if isinstance(item, dict) else None
            if isinstance(inner, dict) and inner.get("type") == "text" and inner.get("text"):
                texts.append(inner["text"])
        return "\n".join(texts) or None

    @staticmethod
    def _replay_plan(updates):
        """Entries of the last plan in a replay, or None."""
        plans = [u.get("entries") for u in updates or [] if u.get("sessionUpdate") == "plan"]
        return plans[-1] if plans else None

    def _load_with_replay(self, client, session_id, on_result):
        """session/load on an ACP-listed backend: collect the replayed history,
        push it to the tab, then hand the load result to `on_result`."""
        client._replay_capture = []

        def on_loaded(result):
            updates, client._replay_capture = client._replay_capture or [], None
            try:
                replayed = self._replay_to_messages(updates)
                if self._backend.display_name.startswith("Claude"):
                    # The replay starts at the newest compaction; the transcript still holds the rest.
                    path = transcript_path(session_id, PORTAL_ROOT)
                    heads = tuple(compact_summary_heads(path))
                    # The generated summary replays as a user message; it is not the user's.
                    replayed = [m for m in replayed
                                if not (m.get("role") == "user" and heads and m.get("text", "").startswith(heads))]
                    replayed = read_earlier_history(path) + replayed
                client._push_js("__acpSessionLoaded", {
                    "sessionId": session_id,
                    "messages": self._merge_turn_ends(replayed, session_id),
                    "plan": self._replay_plan(updates),
                })
            finally:
                on_result(result)

        def on_timeout():
            client._replay_capture = None
            on_result({"error": {"message": "no response after %ds" % client.LOAD_TIMEOUT}})

        client._request("session/load", {
            "sessionId": session_id,
            "cwd": str(PORTAL_ROOT).replace("\\", "/"),
            "mcpServers": [],
        }, on_loaded, timeout=client.LOAD_TIMEOUT, on_timeout=on_timeout)

    @staticmethod
    def _norm_cwd(value):
        """Canonicalize a session cwd so comparisons ignore separator style.

        Sessions are created over ACP with a forward-slash cwd, but kiro-cli
        rewrites the path to the platform's native separators before persisting
        it to session metadata - so it reads back with backslashes on Windows.
        Comparing the raw strings therefore matches nothing. Fold to forward
        slashes, drop any trailing separator, and lowercase (Windows paths are
        case-insensitive, and drive-letter casing varies by caller).
        """
        return str(value).replace("\\", "/").rstrip("/").lower()

    @staticmethod
    def _relative_age(iso_str, now):
        """Convert an ISO timestamp to a human-readable relative age."""
        try:
            iso_str = re.sub(r'(\.\d{6})\d+', r'\1', iso_str)
            dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
            delta = now - dt
            secs = int(delta.total_seconds())
            if secs < 60:
                return f"{secs} seconds ago"
            mins = secs // 60
            if mins < 60:
                return f"{mins} minute{'s' if mins != 1 else ''} ago"
            hours = mins // 60
            if hours < 24:
                return f"{hours} hour{'s' if hours != 1 else ''} ago"
            days = hours // 24
            return f"{days} day{'s' if days != 1 else ''} ago"
        except Exception:
            return ""

    def rename_session(self, session_id, new_title):
        """Rename a session by updating the custom title in preferences."""
        if not new_title:
            return False
        new_title = new_title.strip()[:60]
        try:
            if not session_id:
                client = self._pool.active_client
                session_id = client._session_id if client else None
            if not session_id:
                return False
            def mutate(prefs, sid=session_id, new_title=new_title):
                titles = prefs.get("sessionTitles", {})
                titles[sid] = new_title
                prefs["sessionTitles"] = titles
                # A user rename outranks any title the agent assigns later.
                renamed = set(prefs.get("renamedSessions", []))
                renamed.add(sid)
                prefs["renamedSessions"] = sorted(renamed)
            update_prefs(mutate)
            for tab_id, client in self._pool._clients.items():
                if client._session_id == session_id:
                    client._tab_title = new_title
                    client._push_js("__acpSessionTitle", {"title": new_title})
            self._pool.save_tab_state()
            return True
        except Exception as e:
            logger.error(f"rename_session error: {e}")
            return False

    def load_session(self, session_id):
        """Load an existing session by ID."""
        logger.info("load_session: session=%s (into active tab=%s)",
                    session_id[:8], str(self._pool._active_tab)[:6] if self._pool._active_tab else "-")
        for tab_id, client in self._pool._clients.items():
            if tab_id != self._pool._active_tab and client._session_id == session_id:
                logger.warning("load_session: session %s already in tab=%s", session_id[:8], tab_id[:6])
                # The tab already shows its loading block; settle it.
                self._acp._push_js("__acpSessionLoadFailed", {
                    "sessionId": session_id,
                    "error": "Session already open in another tab",
                })
                return
        threading.Thread(
            target=self._load_session_guarded, args=(session_id,), daemon=True
        ).start()

    def _load_session_guarded(self, session_id):
        """Run a sidebar load; an exception still settles the tab's loading block."""
        try:
            self._load_session_async(session_id)
        except Exception as e:
            logger.exception("load_session: %s failed", session_id[:8])
            self._acp._push_js("__acpSessionLoadFailed", {"sessionId": session_id, "error": str(e)})
            self._acp._state = "ready"
            self._acp._push_state()

    def delete_session(self, session_id):
        """Delete a session by removing its files directly."""
        if session_id == self._acp._session_id:
            return False
        if self._backend.lists_sessions_over_acp:
            client = self._rpc_client()
            result = client.request_sync("session/delete", {"sessionId": session_id}) if client else None
            if not isinstance(result, dict) or "error" in result:
                logger.warning("delete_session(acp) %s failed: %s", session_id[:8], result)
                return False
            self._acp._unregister_owned_session(session_id)
            update_prefs(lambda p: (p.get("turnEnds") or {}).pop(session_id, None))
            logger.info("delete_session(acp): %s", session_id[:8])
            return True
        try:
            sessions_dir = SESSIONS_DIR
            for f in sessions_dir.glob(f"{session_id}*"):
                if f.is_dir():
                    shutil.rmtree(f, ignore_errors=True)
                else:
                    f.unlink(missing_ok=True)
            self._acp._unregister_owned_session(session_id)
            return True
        except Exception:
            return False

    def get_session_history(self, session_id):
        """Read messages from a session's JSONL file."""
        if self._backend.lists_sessions_over_acp:
            # History arrives as a session/load replay; see _load_with_replay.
            return []
        sessions_dir = SESSIONS_DIR
        jsonl_file = sessions_dir / f"{session_id}.jsonl"
        if not jsonl_file.exists():
            return []
        try:
            messages = []
            with open(jsonl_file, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        entry = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    kind = entry.get("kind")
                    data = entry.get("data", {})
                    content = data.get("content", [])
                    ts_meta = entry.get("meta") or data.get("meta") or {}
                    ts = ts_meta.get("timestamp") if isinstance(ts_meta, dict) else None
                    if kind == "Prompt":
                        # Text round-trips directly; image blocks are stored in
                        # full (byte array) and are reconstructed to data URLs
                        # for inline display. Only a block that cannot be rebuilt
                        # becomes a missing-media placeholder.
                        prompt_text = ""
                        prompt_images = []
                        missing_images = 0
                        for c in content:
                            ckind = c.get("kind")
                            if ckind == "text" and c.get("data") and not prompt_text:
                                prompt_text = c["data"]
                            elif ckind == "image":
                                url = _image_block_to_data_url(c)
                                if url:
                                    prompt_images.append(url)
                                else:
                                    missing_images += 1
                            elif ckind and ckind != "text":
                                # Non-text, non-image content we can't display.
                                missing_images += 1
                        if prompt_text or prompt_images or missing_images:
                            msg = {"role": "user", "text": prompt_text, "ts": ts}
                            if prompt_images:
                                msg["images"] = prompt_images
                            if missing_images:
                                msg["missingImages"] = missing_images
                            messages.append(msg)
                    elif kind == "AssistantMessage":
                        text_parts = []
                        tools = []
                        for c in content:
                            if c.get("kind") == "text" and c.get("data"):
                                text_parts.append(c["data"])
                            elif c.get("kind") == "toolUse":
                                td = c.get("data", {})
                                tool_name = td.get("name", "unknown")
                                tool_input = td.get("input", {})
                                skill_match = None
                                if tool_name == "read":
                                    ops = tool_input.get("operations", [])
                                    for op in ops:
                                        p = op.get("path", "")
                                        if p:
                                            skill_match = _SKILL_MD_PATTERN.search(p)
                                            if skill_match:
                                                break
                                    if not skill_match:
                                        p = tool_input.get("path", "")
                                        if p:
                                            skill_match = _SKILL_MD_PATTERN.search(p)
                                if skill_match:
                                    skill_key = skill_match.group(1)
                                    meta = _SKILL_CACHE.get(skill_key, {"name": skill_key, "description": ""})
                                    tools.append({
                                        "role": "skill",
                                        "name": meta.get("name", skill_key),
                                        "description": meta.get("description", ""),
                                    })
                                else:
                                    tools.append({
                                        "role": "tool",
                                        "name": tool_name,
                                        "toolUseId": td.get("toolUseId", ""),
                                    })
                        combined_text = "".join(text_parts).strip()
                        if combined_text:
                            messages.append({"role": "agent", "text": combined_text, "ts": ts})
                        for t in tools:
                            messages.append(t)
                    elif kind == "ToolResults":
                        pass
            return messages
        except Exception as e:
            logger.error(f"get_session_history error: {e}")
            return []

    def _load_session_async(self, session_id):
        self._acp._state = "starting"
        self._acp._push_state()

        if self._backend.lists_sessions_over_acp:
            client = self._acp

            def on_acp_load(result):
                try:
                    if isinstance(result, dict) and "error" in result:
                        err = result["error"]
                        err_msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                        logger.error("sidebar load failed: %s", result)
                        client._push_js("__acpSessionLoadFailed", {"sessionId": session_id, "error": err_msg})
                    else:
                        client._set_session_id(session_id)
                        client._capture_and_push_models(result)
                        client._apply_preferred_model()
                finally:
                    client._state = "ready"
                    client._push_state()

            self._load_with_replay(client, session_id, on_acp_load)
            return

        history = self.get_session_history(session_id)
        self._acp._push_js("__acpSessionLoaded", {"sessionId": session_id, "messages": history})

        throwaway_to_clean = [None]

        def on_load_result(result):
            try:
                if isinstance(result, dict) and "error" in result:
                    err = result["error"]
                    err_msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                    logger.error(f"sidebar load failed: {result}")
                    self._acp._push_js("__acpError", {"error": f"Failed to load session: {err_msg}", "source": "jsonrpc"})
                else:
                    self._acp._session_id = session_id
                    self._acp._save_session_id(session_id)
                # Reap on both outcomes - a failed load leaves the scratch session
                # on disk just the same, where it surfaces as an empty list entry.
                self._acp._reap_scratch_session(throwaway_to_clean[0])
                throwaway_to_clean[0] = None
            finally:
                self._acp._state = "ready"
                self._acp._push_state()

        def on_new_done(result):
            throwaway_id = result.get("sessionId") if isinstance(result, dict) else None
            if throwaway_id:
                self._acp._owned_sessions.add(throwaway_id)
                throwaway_to_clean[0] = throwaway_id
            self._acp._request("session/load", {
                "sessionId": session_id,
                "cwd": str(PORTAL_ROOT).replace("\\", "/"),
                "mcpServers": []
            }, on_load_result)

        cwd = str(PORTAL_ROOT).replace("\\", "/")
        self._acp._request("session/new", {"cwd": cwd, "mcpServers": []}, on_new_done)
