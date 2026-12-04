"""Checks ACPClient.steer: capability gate, the _session/steering request shape, and outcomes."""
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


def make_client(reply):
    client = acp_client.ACPClient()
    client._session_id = "sess-1"
    client._state = "prompting"
    client._steering = True
    sent = []

    def fake_request_sync(method, params=None, timeout=15):
        sent.append((method, params))
        return reply

    client.request_sync = fake_request_sync
    return client, sent


client, sent = make_client({"outcome": "injected"})
expect("injected outcome returned", client.steer("also check tests"), "injected")
expect("one steering request", len(sent), 1)
method, params = sent[0]
expect("method is _session/steering", method, "_session/steering")
expect("session id carried", params["sessionId"], "sess-1")
expect("text block carried", params["prompt"][0].get("text"), "also check tests")
expect("idle turns ask for a normal prompt", params["_meta"], {"steering": {"idleBehavior": "promptRequired"}})

client, sent = make_client({"outcome": "promptRequired", "reason": "noRunningTurn"})
expect("promptRequired passed through", client.steer("late"), "promptRequired")

client, sent = make_client({"outcome": "injected"})
client._steering = False
expect("no steer without the capability", client.steer("x"), None)
expect("no request without the capability", sent, [])

client, sent = make_client({"outcome": "injected"})
client._state = "ready"
expect("no steer when idle", client.steer("x"), None)

client, sent = make_client({"error": {"message": "boom"}})
expect("error reply is None", client.steer("x"), None)

sys.exit(1 if failures else 0)
