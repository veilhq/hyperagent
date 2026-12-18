"""Bots for the sidebar Bots view: goal docs that name a custom agent, joined to its definition.

A goal doc (.hyperspace/goals/*.md) becomes a bot with an optional "- Agent: {name}" metadata line.
Read-only; nothing here edits a goal or a definition.
"""
import re
from pathlib import Path

from helpers import logger

META_RE = re.compile(r"^- (Status|Standing|Agent):\s*(.+?)\s*$")
MILESTONE_RE = re.compile(r"^- \[([ xX])\]\s+(.+?)\s*$")
CHECKIN_RE = re.compile(r"^###\s+(\d{4}-\d{2}-\d{2})")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
STATUS_RANK = {"active": 0, "paused": 1, "done": 2}


def read_goal(path):
    """Title, status, agent, milestone counts, next open milestone, and latest check-in date of one goal doc."""
    path = Path(path)
    goal = {"slug": path.stem, "title": path.stem, "status": "", "standing": "", "agent": "", "done": 0, "total": 0,
            "next": "", "checkin": "", "path": str(path)}
    section, titled = None, False
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not titled and line.startswith("# "):
            goal["title"], titled = line[2:].strip(), True
        elif line.startswith("## "):
            section = line[3:].strip().lower()
        elif section is None:
            meta = META_RE.match(line)
            if meta:
                goal[meta.group(1).lower()] = meta.group(2)
        elif section == "milestones":
            milestone = MILESTONE_RE.match(line)
            if milestone:
                goal["total"] += 1
                if milestone.group(1) == " ":
                    goal["next"] = goal["next"] or milestone.group(2)
                else:
                    goal["done"] += 1
        elif section == "check-ins":
            checkin = CHECKIN_RE.match(line)
            if checkin and checkin.group(1) > goal["checkin"]:
                goal["checkin"] = checkin.group(1)
    goal["standing"] = goal["standing"].lower() == "yes"
    return goal


def _unavailable(agent, definitions, wanted):
    """Why the agent cannot run a tab on the active backend, or "" when it can."""
    named = [d for d in definitions if d["name"] == agent]
    if not named:
        return "No agent definition named %s" % agent
    if not wanted:
        return "This backend cannot run a custom agent in a tab"
    if not any(d["backend"] == wanted for d in named):
        return "%s is a %s agent; this backend runs %s agents" % (agent, named[0]["backend"], wanted)
    return ""


def list_bots(goals_dir, definitions, wanted_backend):
    """Every goal naming an agent, active first, each with an `unavailable` reason ("" when it can open)."""
    goals_dir = Path(goals_dir)
    bots = []
    for path in sorted(goals_dir.glob("*.md")) if goals_dir.is_dir() else []:
        if path.name.startswith("_"):
            continue
        try:
            goal = read_goal(path)
        except OSError as e:
            logger.warning("goal doc unreadable: %s (%s)", path, e)
            continue
        if not goal["agent"]:
            continue
        goal["unavailable"] = _unavailable(goal["agent"], definitions, wanted_backend)
        goal["color"] = next((d.get("color") or "" for d in definitions if d["name"] == goal["agent"]), "")
        bots.append(goal)
    bots.sort(key=lambda b: (STATUS_RANK.get(b["status"].lower(), 3), b["title"].lower()))
    return bots


SKIP_APPROVAL_LINE = "Approval mode: skip - the Operator pre-approved drafts for this session."


def first_prompt(bot, workspace, skip_approval=False):
    """The opening prompt of a bot's tab: read the goal doc, restate it, then work its next milestone.

    skip_approval appends the line that tells the agent its drafts are pre-approved for this session."""
    try:
        where = Path(bot["path"]).relative_to(Path(workspace)).as_posix()
    except ValueError:
        where = Path(bot["path"]).as_posix()
    if bot.get("standing") and not bot.get("next"):
        prompt = ("You are running as a bot for the standing goal in %s. Read that goal doc first. "
                  "Open your reply by restating the goal and the cycle you will run in two or three lines, "
                  "then run one cycle as the goal's Each cycle line and your agent instructions say. "
                  "Check in on the goal doc when the cycle moves something." % where)
    else:
        prompt = ("You are running as a bot for the goal in %s. Read that goal doc first. "
                  "Open your reply by restating the goal and its next open milestone in two or three lines, "
                  "then work toward that milestone as your agent instructions say. "
                  "Check in on the goal doc when a milestone moves." % where)
    return prompt + "\n\n" + SKIP_APPROVAL_LINE if skip_approval else prompt


def valid_slug(slug):
    return isinstance(slug, str) and bool(SLUG_RE.match(slug))
