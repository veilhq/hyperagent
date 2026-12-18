"""Custom agent definitions for the sidebar Agents view.

Reads Claude Code subagents (.claude/agents/*.md frontmatter, workspace and user) and kiro-cli
agents (.kiro/agents/*.json, workspace and user). Read-only; nothing here edits a definition.
"""
import json
from pathlib import Path

from helpers import logger


def _frontmatter(text):
    """Flat key/value frontmatter, with "- item" lines folded into a list under the last key."""
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    fields, last = {}, None
    for line in text[3:end].splitlines():
        stripped = line.strip()
        if stripped.startswith("- ") and last:
            current = fields.get(last)
            fields[last] = (current if isinstance(current, list) else []) + [stripped[2:].strip()]
        elif ":" in line and not line.startswith((" ", "\t")):
            key, _, value = line.partition(":")
            last = key.strip()
            fields[last] = value.strip().strip("'\"")
    return fields


def _tool_list(value):
    if isinstance(value, list):
        return [str(v).strip() for v in value if str(v).strip()]
    if isinstance(value, str) and value.strip():
        return [part.strip() for part in value.strip("[]").split(",") if part.strip()]
    return []


def _claude_agents(folder, scope):
    found = []
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        try:
            fields = _frontmatter(path.read_text(encoding="utf-8"))
        except OSError as e:
            logger.warning("agent definition unreadable: %s (%s)", path, e)
            continue
        found.append({
            "name": fields.get("name") or path.stem, "description": fields.get("description") or "",
            "model": fields.get("model") or "inherit", "tools": _tool_list(fields.get("tools")),
            "disallowed": _tool_list(fields.get("disallowedTools")), "skills": _tool_list(fields.get("skills")),
            "color": fields.get("color") or "", "backend": "claude-code", "scope": scope, "path": str(path),
        })
    return found


def _kiro_agents(folder, scope):
    found = []
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            logger.warning("agent definition unreadable: %s (%s)", path, e)
            continue
        if not isinstance(data, dict):
            continue
        found.append({
            "name": data.get("name") or path.stem, "description": data.get("description") or "",
            "model": data.get("model") or "default", "tools": _tool_list(data.get("tools")),
            "disallowed": [], "skills": [], "color": "", "backend": "kiro", "scope": scope, "path": str(path),
        })
    return found


def list_definitions(workspace, home=None):
    """Workspace then user definitions for both backends, as display dicts."""
    home = Path(home) if home else Path.home()
    workspace = Path(workspace)
    return (_claude_agents(workspace / ".claude" / "agents", "workspace")
            + _claude_agents(home / ".claude" / "agents", "user")
            + _kiro_agents(workspace / ".kiro" / "agents", "workspace")
            + _kiro_agents(home / ".kiro" / "agents", "user"))
