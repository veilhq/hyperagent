"""Checks the ignored-Stop detection: grace period, turn-work update types, one cue per Stop, no-session case."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import acp_client  # noqa: E402

failures = []


def expect(label, actual, wanted):
    ok = actual == wanted
    print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": got {actual!r}, wanted {wanted!r}"))
    if not ok:
        failures.append(label)


def make_client(session_id="sess-1"):
    client = acp_client.ACPClient()
    client._session_id = session_id
    client._state = "prompting"
    client._prompt_start = acp_client.time.time()
    pushed = []
    client._push_js = lambda fn, data=None: pushed.append((fn, data))
    client._notify = lambda method, params=None: None
    client._persist_turn_end = lambda data: None
    return client, pushed


def cues(pushed):
    return [data["reason"] for fn, data in pushed if fn == "__acpCancelIgnored"]


client, pushed = make_client()
client.cancel()
expect("stop settles the turn", client._state, "ready")
client._note_ignored_cancel("agent_message_chunk")
expect("no cue inside the grace period", cues(pushed), [])

client._cancelled_at -= client.CANCEL_GRACE + 1
client._note_ignored_cancel("usage_update")
expect("bookkeeping updates do not count as work", cues(pushed), [])
client._note_ignored_cancel("tool_call")
expect("work past the grace period pushes the cue", cues(pushed), ["stillWorking"])
client._note_ignored_cancel("agent_message_chunk")
expect("cue pushed once per Stop", cues(pushed), ["stillWorking"])

client._state = "prompting"
client.cancel()
client._cancelled_at -= client.CANCEL_GRACE + 1
client._note_ignored_cancel("agent_thought_chunk")
expect("a new Stop re-arms the cue", cues(pushed), ["stillWorking", "stillWorking"])

client, pushed = make_client(session_id=None)
client.cancel()
expect("prompting with no session offers a restart", cues(pushed), ["noSession"])
expect("no-session tab stays prompting", client._state, "prompting")

client, pushed = make_client()
client._state = "ready"
client.cancel()
expect("stop while idle pushes nothing", cues(pushed), [])

sys.exit(1 if failures else 0)
