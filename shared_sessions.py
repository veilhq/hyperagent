"""Shared session files: a JSON wrapper around a transcript that records who sent it and from which backend.

Export wraps a saved session's transcript lines; import writes them back where the matching
backend keeps sessions, rewriting the working directory (and the session id on a clash) so the
session lists and loads here.
"""
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "hyperagent-shared-session"
VERSION = 1
FILE_SUFFIX = ".hyperagent-session.json"
MAX_BYTES = 64 * 1024 * 1024


def _now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_share(session_id, backend, title, sender, transcript_file, meta_file=None):
    """The wrapper dict for one session; raises OSError when the transcript cannot be read."""
    lines = [line for line in Path(transcript_file).read_text(encoding="utf-8").splitlines() if line.strip()]
    meta = None
    if meta_file and Path(meta_file).exists():
        meta = json.loads(Path(meta_file).read_text(encoding="utf-8"))
    return {"format": FORMAT, "version": VERSION, "sender": sender or "", "backend": backend,
            "sessionId": session_id, "title": title or "", "exported": _now_iso(),
            "meta": meta, "transcript": lines}


def parse_share(raw):
    """Validated wrapper from file text; raises ValueError naming what is wrong."""
    if len(raw) > MAX_BYTES:
        raise ValueError("file is larger than %d MB" % (MAX_BYTES // (1024 * 1024)))
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise ValueError("not a shared session file")
    if data.get("version") != VERSION:
        raise ValueError("unsupported shared session version %r" % data.get("version"))
    if not isinstance(data.get("transcript"), list) or not data["transcript"]:
        raise ValueError("the shared session has no transcript")
    if data.get("backend") not in ("claude-code", "kiro"):
        raise ValueError("unknown backend %r" % data.get("backend"))
    return data


def _rewrite_claude_line(line, session_id, cwd):
    try:
        record = json.loads(line)
    except ValueError:
        return line
    if not isinstance(record, dict):
        return line
    if "sessionId" in record:
        record["sessionId"] = session_id
    if "cwd" in record:
        record["cwd"] = cwd
    return json.dumps(record, ensure_ascii=False)


def install_claude(share, cwd, path_for):
    """Write a Claude Code share into its project folder; path_for(session_id) gives the transcript path."""
    session_id = share.get("sessionId") or str(uuid.uuid4())
    if path_for(session_id).exists():
        session_id = str(uuid.uuid4())
    target = path_for(session_id)
    target.parent.mkdir(parents=True, exist_ok=True)
    body = "\n".join(_rewrite_claude_line(line, session_id, cwd) for line in share["transcript"]) + "\n"
    target.write_text(body, encoding="utf-8")
    return session_id


def install_kiro(share, cwd, sessions_dir):
    """Write a kiro-cli share (transcript plus metadata) into the sessions folder."""
    sessions_dir = Path(sessions_dir)
    session_id = share.get("sessionId") or str(uuid.uuid4())
    if (sessions_dir / f"{session_id}.jsonl").exists() or (sessions_dir / f"{session_id}.json").exists():
        session_id = str(uuid.uuid4())
    meta = dict(share.get("meta") or {})
    meta.update({"session_id": session_id, "cwd": cwd, "title": share.get("title") or meta.get("title") or ""})
    meta.pop("parent_session_id", None)
    meta.setdefault("created_at", _now_iso())
    meta["updated_at"] = _now_iso()
    sessions_dir.mkdir(parents=True, exist_ok=True)
    (sessions_dir / f"{session_id}.jsonl").write_text("\n".join(share["transcript"]) + "\n", encoding="utf-8")
    (sessions_dir / f"{session_id}.json").write_text(json.dumps(meta), encoding="utf-8")
    return session_id
