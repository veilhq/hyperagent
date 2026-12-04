"""Session recap read from a transcript: first prompt, last reply, turns, span, and footprint.

The footprint is the skills loaded, workflows run, and files written or edited. Both the
Claude Code and kiro-cli transcript shapes are read. Results are cached per file by mtime
and size, so a hover over an unchanged session never rereads the transcript.
"""
import json
import re
import threading
from datetime import datetime, timezone
from pathlib import Path

from helpers import _SKILL_MD_PATTERN

PREVIEW_CHARS = 280
_CACHE = {}
_CACHE_LOCK = threading.Lock()
_CACHE_MAX = 200

# User text that is harness chrome, not something the Operator typed.
_SKIP_PROMPT_PREFIXES = ("<command-", "<local-command", "<system-reminder>", "<task-notification>",
                         "Caveat: The messages below")
_WORKFLOW_NAME = re.compile(r"""name\s*:\s*['"]([^'"]+)['"]""")
_CLAUDE_EDIT_TOOLS = {"Edit": "file_path", "MultiEdit": "file_path", "NotebookEdit": "notebook_path"}
_KIRO_WRITE_TOOLS = ("write", "fs_write")


_MARKDOWN_MARKS = re.compile(r"\*\*|__|`|^#+\s*", re.M)


def _clip(text):
    text = " ".join(_MARKDOWN_MARKS.sub("", text or "").split())
    return text if len(text) <= PREVIEW_CHARS else text[:PREVIEW_CHARS - 3].rstrip() + "..."


def _new_recap():
    return {"firstPrompt": "", "lastReply": "", "turns": 0, "started": "", "ended": "",
            "branch": "", "skills": [], "workflows": [], "files": []}


class _Footprint:
    """Ordered, de-duplicated skills, workflows, and files for one transcript."""

    def __init__(self, root):
        self.root = root
        self.skills, self.workflows, self.files = [], [], {}

    def skill(self, name):
        if name and name not in self.skills:
            self.skills.append(name)

    def workflow(self, name):
        if name and name not in self.workflows:
            self.workflows.append(name)

    def file(self, path, action):
        if not path:
            return
        rel = _relative(path, self.root)
        # A file written once and edited later still reads as created by the session.
        if self.files.get(rel) != "write":
            self.files[rel] = action

    def apply(self, recap):
        recap["skills"] = self.skills
        recap["workflows"] = self.workflows
        recap["files"] = [{"path": p, "action": a} for p, a in self.files.items()]


def _relative(path, root):
    text = str(path).replace("\\", "/")
    if root:
        base = str(root).replace("\\", "/").rstrip("/") + "/"
        if text.lower().startswith(base.lower()):
            return text[len(base):]
    return text


def _iter_records(path):
    with open(path, "rb") as handle:
        for line in handle:
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if isinstance(record, dict):
                yield record


def _prompt_text(content):
    """The typed text of a user message, or "" when it is tool output or harness chrome."""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        if any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            return ""
        text = "\n".join(b.get("text") or "" for b in content if isinstance(b, dict) and b.get("type") == "text")
    else:
        return ""
    text = text.strip()
    if not text or text.startswith(_SKIP_PROMPT_PREFIXES):
        return ""
    return text


def _workflow_name(tool_input):
    name = tool_input.get("name") or tool_input.get("workflow")
    if name:
        return str(name)
    match = _WORKFLOW_NAME.search(str(tool_input.get("script") or ""))
    return match.group(1) if match else "workflow"


def claude_recap(path, root=None):
    """Recap of a Claude Code transcript (~/.claude/projects/<slug>/<id>.jsonl)."""
    recap, foot = _new_recap(), _Footprint(root)
    for record in _iter_records(path):
        if record.get("isSidechain"):
            continue
        stamp = record.get("timestamp")
        kind = record.get("type")
        if stamp and kind in ("user", "assistant"):
            recap["started"] = recap["started"] or stamp
            recap["ended"] = stamp
        if record.get("gitBranch"):
            recap["branch"] = record["gitBranch"]
        message = record.get("message") or {}
        if kind == "user" and not record.get("isMeta") and not record.get("isCompactSummary"):
            text = _prompt_text(message.get("content"))
            if text:
                recap["turns"] += 1
                if not recap["firstPrompt"]:
                    recap["firstPrompt"] = _clip(text)
        elif kind == "assistant":
            for block in message.get("content") or []:
                if not isinstance(block, dict):
                    continue
                if block.get("type") == "text" and (block.get("text") or "").strip():
                    recap["lastReply"] = block["text"]
                elif block.get("type") == "tool_use":
                    _claude_tool(block.get("name") or "", block.get("input") or {}, foot)
    recap["lastReply"] = _clip(recap["lastReply"])
    foot.apply(recap)
    return recap


def _claude_tool(name, tool_input, foot):
    if not isinstance(tool_input, dict):
        return
    if name == "Skill":
        foot.skill(tool_input.get("skill") or tool_input.get("command"))
    elif name == "Workflow":
        foot.workflow(_workflow_name(tool_input))
    elif name == "Write":
        foot.file(tool_input.get("file_path"), "write")
    elif name in _CLAUDE_EDIT_TOOLS:
        foot.file(tool_input.get(_CLAUDE_EDIT_TOOLS[name]), "edit")


def _epoch_iso(value):
    try:
        return datetime.fromtimestamp(float(value), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def kiro_recap(path, root=None):
    """Recap of a kiro-cli transcript (SESSIONS_DIR/<id>.jsonl)."""
    recap, foot = _new_recap(), _Footprint(root)
    for record in _iter_records(path):
        data = record.get("data") or {}
        stamp = _epoch_iso((data.get("meta") or {}).get("timestamp"))
        if stamp:
            recap["started"] = recap["started"] or stamp
            recap["ended"] = stamp
        blocks = [b for b in data.get("content") or [] if isinstance(b, dict)]
        kind = record.get("kind")
        if kind == "Prompt":
            text = "\n".join(str(b.get("data") or "") for b in blocks if b.get("kind") == "text").strip()
            if text:
                recap["turns"] += 1
                if not recap["firstPrompt"]:
                    recap["firstPrompt"] = _clip(text)
        elif kind == "AssistantMessage":
            for block in blocks:
                if block.get("kind") == "text" and str(block.get("data") or "").strip():
                    recap["lastReply"] = str(block["data"])
                elif block.get("kind") == "toolUse":
                    use = block.get("data") or {}
                    _kiro_tool(use.get("name") or "", use.get("input") or {}, foot)
    recap["lastReply"] = _clip(recap["lastReply"])
    foot.apply(recap)
    return recap


def _kiro_tool(name, tool_input, foot):
    if not isinstance(tool_input, dict):
        return
    if name in _KIRO_WRITE_TOOLS:
        action = "write" if tool_input.get("command") == "create" else "edit"
        foot.file(tool_input.get("path"), action)
    elif name in ("read", "fs_read"):
        for op in tool_input.get("operations") or []:
            match = _SKILL_MD_PATTERN.search(str((op or {}).get("path") or "")) if isinstance(op, dict) else None
            if match:
                foot.skill(match.group(1))


def recap_for(path, kind, root=None):
    """Cached recap for a transcript; kind is "claude" or "kiro". None when the file is missing."""
    path = Path(path)
    try:
        stat = path.stat()
    except OSError:
        return None
    key = (str(path), kind)
    stamp = (stat.st_mtime_ns, stat.st_size)
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and hit[0] == stamp:
            return hit[1]
    recap = (claude_recap if kind == "claude" else kiro_recap)(path, root)
    with _CACHE_LOCK:
        if len(_CACHE) >= _CACHE_MAX:
            _CACHE.pop(next(iter(_CACHE)))
        _CACHE[key] = (stamp, recap)
    return recap
