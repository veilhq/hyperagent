"""Checks the session recap parsers, agent definition reader, and shared session round trip."""
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import agent_definitions  # noqa: E402
import session_recap  # noqa: E402
import shared_sessions  # noqa: E402

ROOT = "C:/work/ws"


def write_lines(path, records):
    path.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")


def claude_fixture(path):
    write_lines(path, [
        {"type": "user", "timestamp": "2026-12-01T10:00:00Z", "gitBranch": "main",
         "message": {"content": "<command-name>/clear</command-name>"}},
        {"type": "user", "timestamp": "2026-12-01T10:00:05Z", "gitBranch": "feature/nav",
         "cwd": "C:/work/ws", "sessionId": "abc-123",
         "message": {"content": [{"type": "text", "text": "Build the   sidebar nav"}]}},
        {"type": "assistant", "timestamp": "2026-12-01T10:01:00Z", "message": {"content": [
            {"type": "tool_use", "name": "Skill", "input": {"skill": "hyperagent"}},
            {"type": "tool_use", "name": "Write", "input": {"file_path": "C:\\work\\ws\\a.py", "content": "x"}},
            {"type": "tool_use", "name": "Edit", "input": {"file_path": "C:/work/ws/a.py"}},
            {"type": "tool_use", "name": "Edit", "input": {"file_path": "C:/work/ws/b.css"}},
            {"type": "tool_use", "name": "Workflow", "input": {"script": "export const meta = { name: 'review-changes' }"}},
            {"type": "text", "text": "Working on it."}]}},
        {"type": "user", "timestamp": "2026-12-01T10:01:01Z",
         "message": {"content": [{"type": "tool_result", "content": "ok"}]}},
        {"type": "assistant", "isSidechain": True, "timestamp": "2026-12-01T11:00:00Z",
         "message": {"content": [{"type": "text", "text": "subagent chatter"}]}},
        {"type": "user", "isMeta": True, "timestamp": "2026-12-01T10:02:00Z", "message": {"content": "meta"}},
        {"type": "user", "timestamp": "2026-12-01T10:03:00Z", "message": {"content": "Second prompt"}},
        {"type": "assistant", "timestamp": "2026-12-01T10:04:00Z",
         "message": {"content": [{"type": "text", "text": "All done."}]}},
        "not a record",
    ])


def kiro_fixture(path):
    write_lines(path, [
        {"version": "v1", "kind": "Prompt", "data": {"content": [{"kind": "text", "data": "Fix the bug"}],
                                                      "meta": {"timestamp": 1764583200}}},
        {"version": "v1", "kind": "AssistantMessage", "data": {"content": [
            {"kind": "toolUse", "data": {"name": "read", "input": {"operations": [
                {"mode": "Line", "path": "C:/work/ws/.kiro/skills/debugging/SKILL.md"}]}}},
            {"kind": "toolUse", "data": {"name": "write", "input": {"command": "create", "path": "C:/work/ws/new.py"}}},
            {"kind": "toolUse", "data": {"name": "write", "input": {"command": "strReplace", "path": "C:/work/ws/old.py"}}},
            {"kind": "text", "data": "Fixed."}], "meta": {"timestamp": 1764583800}}},
    ])


def main():
    tmp = Path(tempfile.mkdtemp())

    claude = tmp / "claude.jsonl"
    claude_fixture(claude)
    recap = session_recap.recap_for(claude, "claude", ROOT)
    assert recap["firstPrompt"] == "Build the sidebar nav", recap["firstPrompt"]
    assert recap["lastReply"] == "All done."
    assert recap["turns"] == 2
    assert recap["started"] == "2026-12-01T10:00:00Z" and recap["ended"] == "2026-12-01T10:04:00Z"
    assert recap["branch"] == "feature/nav"
    assert recap["skills"] == ["hyperagent"]
    assert recap["workflows"] == ["review-changes"]
    assert recap["files"] == [{"path": "a.py", "action": "write"}, {"path": "b.css", "action": "edit"}], recap["files"]
    # An unchanged file is served from the cache; a missing one gives None.
    assert session_recap.recap_for(claude, "claude", ROOT) is recap
    assert session_recap.recap_for(tmp / "missing.jsonl", "claude", ROOT) is None

    kiro = tmp / "kiro.jsonl"
    kiro_fixture(kiro)
    recap = session_recap.recap_for(kiro, "kiro", ROOT)
    assert recap["firstPrompt"] == "Fix the bug" and recap["lastReply"] == "Fixed." and recap["turns"] == 1
    assert recap["skills"] == ["debugging"]
    assert recap["files"] == [{"path": "new.py", "action": "write"}, {"path": "old.py", "action": "edit"}]
    assert recap["started"] == "2025-12-01T10:00:00Z", recap["started"]

    # Agent definitions: Claude frontmatter (inline and list tools) and kiro JSON.
    ws, home = tmp / "ws", tmp / "home"
    (ws / ".claude" / "agents").mkdir(parents=True)
    (ws / ".claude" / "agents" / "reviewer.md").write_text(
        "---\nname: reviewer\ndescription: Reviews diffs\nmodel: sonnet\ntools: Read, Grep\n"
        "disallowedTools: Edit, Write\nskills:\n  - pr-review\n---\nBody", encoding="utf-8")
    (home / ".claude" / "agents").mkdir(parents=True)
    (home / ".claude" / "agents" / "scout.md").write_text(
        "---\nname: scout\ndescription: Finds files\ntools:\n  - Glob\n  - Grep\n---\n", encoding="utf-8")
    (ws / ".kiro" / "agents").mkdir(parents=True)
    (ws / ".kiro" / "agents" / "hyperspace.json").write_text(
        json.dumps({"name": "hyperspace", "description": "Main agent", "tools": ["*"]}), encoding="utf-8")
    found = agent_definitions.list_definitions(ws, home)
    assert [(d["name"], d["scope"], d["backend"]) for d in found] == [
        ("reviewer", "workspace", "claude-code"), ("scout", "user", "claude-code"), ("hyperspace", "workspace", "kiro")]
    assert found[0]["tools"] == ["Read", "Grep"] and found[0]["model"] == "sonnet"
    assert found[0]["disallowed"] == ["Edit", "Write"] and found[0]["skills"] == ["pr-review"]
    assert found[1]["tools"] == ["Glob", "Grep"] and found[1]["model"] == "inherit"
    assert found[1]["disallowed"] == [] and found[1]["skills"] == []

    # Shared sessions: export wraps, parse validates, install rewrites cwd and dodges id clashes.
    share = shared_sessions.build_share("abc-123", "claude-code", "Nav work", "sender", claude)
    raw = json.dumps(share)
    parsed = shared_sessions.parse_share(raw)
    assert parsed["sender"] == "sender" and len(parsed["transcript"]) == 9
    for bad in ('{"format": "x"}', json.dumps(dict(share, version=9)), json.dumps(dict(share, transcript=[]))):
        try:
            shared_sessions.parse_share(bad)
            raise AssertionError("accepted a bad share: " + bad[:40])
        except ValueError:
            pass
    project = tmp / "project"
    path_for = lambda sid: project / (sid + ".jsonl")  # noqa: E731
    sid = shared_sessions.install_claude(share, "D:/here", path_for)
    assert sid == "abc-123"
    second = shared_sessions.install_claude(share, "D:/here", path_for)
    assert second != sid
    record = json.loads(path_for(second).read_text(encoding="utf-8").splitlines()[1])
    assert record["cwd"] == "D:/here" and record["sessionId"] == second, record

    kiro_share = shared_sessions.build_share("k-1", "kiro", "Bug", "sender", kiro)
    kiro_share["meta"] = {"session_id": "k-1", "cwd": "C:/elsewhere", "parent_session_id": "p", "title": "Bug"}
    sessions_dir = tmp / "kiro-sessions"
    kid = shared_sessions.install_kiro(kiro_share, "D:/here", sessions_dir)
    meta = json.loads((sessions_dir / (kid + ".json")).read_text(encoding="utf-8"))
    assert meta["cwd"] == "D:/here" and "parent_session_id" not in meta and meta["session_id"] == kid
    print("session recap, agent definitions, shared sessions: ok")


main()
