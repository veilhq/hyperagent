#!/usr/bin/env python3
"""
Hyperagent - Standalone AI chat app powered by Kiro CLI's ACP protocol.

Runs as an independent PyWebView process. Can be launched from Hypervisor
or directly (Start menu, taskbar shortcut, etc.).

Usage:
    pythonw hyperagent.py
"""

import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import webview

from helpers import (
    ICON_FILE,
    PREFS_FILE,
    PORTAL_ROOT,
    SESSIONS_DIR,
    _write_prefs_atomic,
    logger,
)
from acp_pool import ACPClientPool
from bridge_api import HyperagentAPI
from sprite_window import StatusSprite, sprite_enabled, use_per_monitor_dpi

# Auto-build: regenerate generated_html.py from current source before import
import sys
from launch_build import build_or_warn, with_notice
_build_notice = build_or_warn(Path(__file__).parent, "Hyperagent")
from generated_html import HTML, SPRITE_HTML
HTML = with_notice(HTML, _build_notice)
from window_chrome import apply_window_chrome
import run_state
import visor_service


# ---------------------------------------------------------------------------
# Theme watcher
# ---------------------------------------------------------------------------

def _start_theme_watcher(window, api, sprite=None):
    """Push shared theme changes to the frontend, the status sprite and the light-mode class."""
    import theme_prefs

    def _push(palette):
        window.evaluate_js(theme_prefs.apply_js(palette))
        if sprite:
            sprite.push_accent(palette)
        verb = "add" if palette.get("lightMode") else "remove"
        window.evaluate_js("document.documentElement.classList.%s('a11y-bw-theme')" % verb)

    theme_prefs.watch(_push)


# ---------------------------------------------------------------------------
# Stale lock cleanup
# ---------------------------------------------------------------------------

def _cleanup_stale_locks(sessions_dir):
    """Remove lock files whose owning kiro-cli process is orphaned (parent bridge dead)."""
    if not sessions_dir or not sessions_dir.exists():
        return
    import ctypes
    kernel32 = ctypes.windll.kernel32
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    PROCESS_TERMINATE = 0x0001
    cleaned = 0

    my_pid = os.getpid()

    for lock_file in sessions_dir.glob("*.lock"):
        try:
            data = json.loads(lock_file.read_text(encoding="utf-8"))
            pid = int(data.get("pid", 0))
            if pid == 0:
                lock_file.unlink(missing_ok=True)
                cleaned += 1
                continue
            if pid == my_pid:
                continue
            # Check if the process's parent (bridge) is still alive
            parent_pid = _get_parent_pid(pid)
            if parent_pid is not None:
                # Parent exists - check if it's still running
                handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, parent_pid)
                if handle:
                    kernel32.CloseHandle(handle)
                    continue  # Parent alive - lock is valid
            # Parent dead or unknown - orphan. Kill the kiro-cli process and remove lock.
            handle = kernel32.OpenProcess(PROCESS_TERMINATE, False, pid)
            if handle:
                kernel32.TerminateProcess(handle, 1)
                kernel32.CloseHandle(handle)
                logger.info("startup: killed orphaned kiro-cli pid=%d", pid)
            lock_file.unlink(missing_ok=True)
            cleaned += 1
        except Exception:
            pass
    if cleaned:
        logger.info("startup: cleaned %d stale lock file(s)", cleaned)


def _get_parent_pid(pid):
    """Get the parent PID of a process on Windows using toolhelp32 snapshot."""
    try:
        import ctypes
        import ctypes.wintypes

        TH32CS_SNAPPROCESS = 0x00000002

        class PROCESSENTRY32(ctypes.Structure):
            _fields_ = [
                ("dwSize", ctypes.wintypes.DWORD),
                ("cntUsage", ctypes.wintypes.DWORD),
                ("th32ProcessID", ctypes.wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
                ("th32ModuleID", ctypes.wintypes.DWORD),
                ("cntThreads", ctypes.wintypes.DWORD),
                ("th32ParentProcessID", ctypes.wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", ctypes.wintypes.DWORD),
                ("szExeFile", ctypes.c_char * 260),
            ]

        kernel32 = ctypes.windll.kernel32
        snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snapshot == -1:
            return None
        try:
            entry = PROCESSENTRY32()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32)
            if not kernel32.Process32First(snapshot, ctypes.byref(entry)):
                return None
            while True:
                if entry.th32ProcessID == pid:
                    return entry.th32ParentProcessID
                if not kernel32.Process32Next(snapshot, ctypes.byref(entry)):
                    break
        finally:
            kernel32.CloseHandle(snapshot)
    except Exception:
        pass
    return None


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    run_state.set_app_id("hyperagent")
    logger.info("main() starting")

    # Clean up empty sessions (0 messages) left over from scratch session protocol.
    # Only delete sessions NOT owned by the user. Ownership is the union of the
    # explicit ownedSessions set and every session that carries a title - a
    # titled session was created and prompted by the user, so it is protected
    # even if it never made it into ownedSessions (registration drift).
    sessions_dir = SESSIONS_DIR
    if sessions_dir.exists():
        owned = set()
        if PREFS_FILE.exists():
            try:
                _p = json.loads(PREFS_FILE.read_text(encoding="utf-8"))
                owned = set(_p.get("ownedSessions", []))
                owned |= set(_p.get("sessionTitles", {}).keys())
            except Exception:
                pass
        for jsonl in sessions_dir.glob("*.jsonl"):
            if jsonl.stat().st_size == 0:
                sid = jsonl.stem
                if sid in owned:
                    continue
                for f in sessions_dir.glob(f"{sid}*"):
                    f.unlink(missing_ok=True)

    # Clear stale tab/session associations from preferences
    if PREFS_FILE.exists():
        try:
            prefs = json.loads(PREFS_FILE.read_text(encoding="utf-8"))
            changed = False
            for key in ("tabs", "active_tab"):
                if key in prefs:
                    del prefs[key]
                    changed = True
            # Reconcile ownedSessions with sessionTitles on every startup.
            # A titled session is user-created by definition; union its id into
            # ownedSessions so registration drift (e.g. sessions activated via
            # the load path, which never called _register_owned_session) can
            # never hide a real session from the sidebar.
            titles = prefs.get("sessionTitles", {})
            if titles:
                owned = set(prefs.get("ownedSessions", []))
                merged = owned | set(titles.keys())
                if merged != owned:
                    prefs["ownedSessions"] = sorted(merged)
                    changed = True
                    logger.info("startup: reconciled ownedSessions with titles (+%d)",
                                len(merged) - len(owned))
            if changed:
                _write_prefs_atomic(prefs)
                logger.info("startup: cleared stale tab associations from preferences")
        except Exception:
            pass

    # Clean up orphaned lock files from force-closed sessions
    _cleanup_stale_locks(sessions_dir)

    # Each tab owns a full stack (acp_bridge + kiro-cli + its MCP servers),
    # roughly 350-500 MB. Capped at 3 to bound idle memory footprint.
    pool = ACPClientPool(max_tabs=5)
    api = HyperagentAPI(pool)
    sprite = StatusSprite(pool, api.get_accent, SPRITE_HTML)
    api._status_sprite = sprite

    # Always start fresh with a single tab
    initial_tab = pool.create_tab()
    pool.start_tab(initial_tab)

    icon_path = str(ICON_FILE) if ICON_FILE.exists() else None

    use_per_monitor_dpi()
    window = webview.create_window(
        "Hyperagent",
        html=HTML,
        js_api=api,
        width=700,
        height=850,
        min_size=(500, 400),
        background_color='#000000',
    )
    window.events.closing += sprite.close
    run_state.register("hyperagent", window, logger)

    def on_start():
        time.sleep(1)
        apply_window_chrome("Hyperagent", ICON_FILE, logger)
        pool.set_window(window)
        logger.info("on_start: window ready, connecting protocol")
        # The visor MCP endpoint must answer before tabs connect, or their tools load empty
        visor_service.ensure_running()
        pool.connect_tab(initial_tab)
        _start_theme_watcher(window, api, sprite)
        if sprite_enabled():
            sprite.open()

    webview.start(on_start, icon=icon_path, debug=False)
    pool.save_tab_state()
    pool.stop_all()

    # A backend switch from the UI closes the window and asks for a relaunch;
    # the new process resolves the backend from preferences.json.
    if getattr(api, "restart_requested", False):
        logger.info("relaunching Hyperagent")
        subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve())],
            cwd=str(Path(__file__).resolve().parent),
            creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
            close_fds=True,
        )


if __name__ == "__main__":
    main()
