"""Checks pinned sessions: pin_session edits pinnedSessions, and the list puts pinned rows first in recency order."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import bridge_api  # noqa: E402


def main():
    prefs = {"pinnedSessions": ["b"]}
    bridge_api.update_prefs = lambda mutator: mutator(prefs) or prefs
    api = bridge_api.HyperagentAPI.__new__(bridge_api.HyperagentAPI)

    # Pinning adds once, unpinning removes, and a blank id is refused.
    assert api.pin_session("d", True) and api.pin_session("d", True)
    assert prefs["pinnedSessions"] == ["b", "d"]
    assert api.pin_session("b", False)
    assert prefs["pinnedSessions"] == ["d"]
    assert api.pin_session("", True) is False

    # Sessions arrive newest first; pinned ones move up without losing that order.
    prefs["pinnedSessions"] = ["c", "a"]
    sessions = [{"id": sid} for sid in ("a", "b", "c", "d")]
    bridge_api.HyperagentAPI._apply_pins(sessions, prefs)
    assert [s["id"] for s in sessions] == ["a", "c", "b", "d"]
    assert [s["pinned"] for s in sessions] == [True, True, False, False]
    print("session pins: ok")


main()
