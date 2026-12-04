"""Live per-agent readout for a running workflow, read from the transcript files Claude Code writes as the
run goes: subagents/workflows/wf_<id>/journal.jsonl plus one agent-<id>.jsonl per agent."""

import json
import re
import time
from datetime import datetime
from pathlib import Path

PROJECTS = Path.home() / ".claude" / "projects"
SUMMARY_KEYS = ("command", "file_path", "path", "pattern", "description", "query", "url")
SUMMARY_CHARS = 140
PROMPT_CHARS = 600
NARRATION_CHARS = 240
RESULT_CHARS = 600
SCRIPT_CHARS = 60000
LAUNCH_SLACK_S = 2
STEP_CAP = 40
CACHE_MAX = 400
RUNS_LIMIT = 30
TITLE_WORDS = 8
TITLE_SCAN = 4
TITLE_CUTS = ("; ", ": ", ", ", " - ", " (", " against ", " by ", " with ", " in ", " inside ", " but ", " before ",
              " using ", " so ", " from ", " and report", " and return", " then ")
TITLE_ARTICLES = {"a", "an", "the"}
TITLE_TRAILING = {"and", "or", "for", "to", "of", "with", "on", "at", "this", "these", "that", "your", "our"}
TITLE_VERBS = {
    "add", "analyze", "assess", "audit", "build", "check", "classify", "clean", "collect", "compare", "compile",
    "confirm", "consolidate", "convert", "create", "critique", "debug", "design", "determine", "diagnose", "document",
    "draft", "edit", "estimate", "evaluate", "explore", "extend", "extract", "find", "fix", "gather", "generate",
    "hunt", "identify", "implement", "inventory", "investigate", "list", "map", "measure", "merge", "migrate", "plan",
    "port", "profile", "propose", "rank", "recommend", "refactor", "remove", "rename", "replace", "research",
    "review", "rewrite", "scan", "search", "simplify", "summarize", "survey", "sweep", "test", "trace",
    "triage", "update", "upgrade", "validate", "verify", "wire", "write",
}
_SENTENCE_SPLIT = re.compile(r"(?<=[.?!])\s+")
_ENUM = re.compile(r"\(\d+\)\s*")
_TASK_PREFIX = re.compile(r"^tasks?\s+[\w ,]+?\s+-\s+(.+)$", re.IGNORECASE)
_ROLE_GERUND = re.compile(r"^(?:you are|you're)\s+(\w+ing\b.*)$", re.IGNORECASE)
_cache = {}


def _mtime(path):
    try:
        return path.stat().st_mtime
    except OSError:
        return 0


def _created(path):
    """Creation time on Windows; on other platforms st_ctime is the last metadata change, a later bound."""
    try:
        return path.stat().st_ctime
    except OSError:
        return 0


def locate_run(session_id, name, root=None, claimed=(), since=None):
    """The wf_<id> directory of a session's workflow, skipping runs in claimed: the newest whose script
    file is exactly <name>-wf_<id>.js, else the newest created at or after since (epoch seconds).
    None when no run qualifies yet, so the caller retries on the next update."""
    if not session_id:
        return None
    taken = {str(path) for path in claimed if path}
    runs = []
    for found in (root or PROJECTS).glob("*/%s/subagents/workflows/wf_*" % session_id):
        if found.is_dir() and str(found) not in taken:
            runs.append(found)
    runs.sort(key=_mtime, reverse=True)
    if name:
        for run in runs:
            if (run.parents[2] / "workflows" / "scripts" / ("%s-%s.js" % (name, run.name))).is_file():
                return run
    if since is not None:
        runs = [run for run in runs if _created(run) >= since - LAUNCH_SLACK_S]
    return runs[0] if runs else None


def _lines(path):
    """Parsed JSON lines of a file, cached by size and mtime so an unchanged agent is not re-read."""
    try:
        stat = path.stat()
    except OSError:
        return []
    key = str(path)
    hit = _cache.pop(key, None)
    if hit and hit[0] == (stat.st_size, stat.st_mtime):
        _cache[key] = hit
        return hit[1]
    rows = []
    try:
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    continue
    except OSError:
        return []
    _cache[key] = ((stat.st_size, stat.st_mtime), rows)
    while len(_cache) > CACHE_MAX:
        del _cache[next(iter(_cache))]
    return rows


def _stamp(value):
    """Epoch milliseconds of an ISO timestamp, or None."""
    try:
        return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
    except (AttributeError, ValueError):
        return None


def _summary(tool_input):
    if not isinstance(tool_input, dict):
        return ""
    for key in SUMMARY_KEYS:
        if tool_input.get(key):
            return " ".join(str(tool_input[key]).split())[:SUMMARY_CHARS]
    return ""


def _text(content):
    """Plain text of a message content value (string or block list)."""
    if isinstance(content, str):
        return content
    return " ".join(b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text")


def _result_text(value):
    return value if isinstance(value, str) else json.dumps(value)


def _clip(text, limit):
    return " ".join((text or "").split())[:limit]


def _task(rows):
    """The raw task text an agent was given: the computed-task message when present, else the first user text."""
    first = None
    for row in rows:
        if row.get("type") != "user":
            continue
        text = _text((row.get("message") or {}).get("content"))
        if not text.strip():
            continue
        first = first or text
        if "computed task" in text[:200]:
            return text.split("follows:", 1)[-1]
    return first or ""


def _sentences(text):
    """Sentences of a task, line by line, whitespace-collapsed."""
    out = []
    for line in (text or "").splitlines():
        for part in _SENTENCE_SPLIT.split(line.strip()):
            part = " ".join(part.split())
            if part:
                out.append(part)
    return out


def _shorten(sentence):
    """A sentence cut to a title: first clause, paths reduced to file names, articles dropped, 8 words max."""
    text = _ENUM.sub("", sentence).rstrip(".?!")
    cut = len(text)
    for sep in TITLE_CUTS:
        at = text.find(sep)
        while at != -1 and len(text[:at].split()) < 2:
            at = text.find(sep, at + 1)
        if at != -1:
            cut = min(cut, at)
    words = []
    for word in text[:cut].split():
        if "/" in word or "\\" in word:
            word = word.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
        if len(word) >= 4 and word.isalpha() and word.isupper():
            word = word.lower()
        if word.lower() not in TITLE_ARTICLES and word:
            words.append(word.rstrip(":,"))
    words = words[:TITLE_WORDS]
    while words and words[-1].lower() in TITLE_TRAILING:
        words.pop()
    title = " ".join(words)
    return title[:1].upper() + title[1:]


def _candidate(sentence):
    """The title a sentence yields when it states a task, else None."""
    task = _TASK_PREFIX.match(sentence)
    if task:
        return _shorten(task.group(1))
    role = _ROLE_GERUND.match(sentence)
    if role:
        sentence = role.group(1)
    first = sentence.split(" ", 1)[0].rstrip(":,").lower()
    if first in TITLE_VERBS or (role and first.endswith("ing")):
        return _shorten(sentence)
    return None


def label_title(label):
    """A script label made readable: 'review:backend' -> 'Review backend'."""
    head, _, key = (label or "").partition(":")
    readable = " ".join((head + " " + key).replace("-", " ").replace("_", " ").split())
    return (readable[:1].upper() + readable[1:]) or "Agent"


def title_for(task, label=None):
    """A short plain-language title for an agent from the opening sentences of its task, else its label."""
    for sentence in _sentences(task)[:TITLE_SCAN]:
        title = _candidate(sentence)
        if title and len(title.split()) >= 2:
            return title
    return label_title(label)


def titles_for(agents, tasks):
    """Titles for a run's agents. Siblings whose task titles collide take their labels instead, when the
    label carries a descriptive key, so each agent stays distinguishable."""
    found = [title_for(task, agent["label"]) for agent, task in zip(agents, tasks)]
    titles = []
    for i, agent in enumerate(agents):
        clash = any(found[j] == found[i] and agents[j]["label"] != agent["label"] for j in range(len(agents)) if j != i)
        key = (agent["label"] or "").partition(":")[2]
        use_label = clash and re.search(r"[A-Za-z]", key or agent["label"] or "")
        titles.append(label_title(agent["label"]) if use_label else found[i])
    return titles


def _agent(base, started, finished, now_ms):
    """One agent's row from its transcript."""
    rows = _lines(base / ("agent-%s.jsonl" % started["agentId"]))
    tools = {}
    tool_ms = {}
    opened = {}
    steps = []
    open_steps = {}
    out_tokens = turns = ctx = last_out = errors = blocked = thinking = 0
    cache_read = cache_total = 0
    model = last_tool = last_summary = narration = stop = effort = None
    first = last = None
    for row in rows:
        stamp = _stamp(row.get("timestamp"))
        if stamp is not None:
            first = stamp if first is None else first
            last = stamp
        kind = row.get("type")
        if kind == "api-request":
            effort = ((row.get("params") or {}).get("output_config") or {}).get("effort") or effort
            continue
        message = row.get("message") or {}
        if kind == "user":
            for block in message.get("content") or []:
                if not isinstance(block, dict) or block.get("type") != "tool_result":
                    continue
                began = opened.pop(block.get("tool_use_id"), None)
                if began and stamp is not None:
                    tool_ms[began[0]] = tool_ms.get(began[0], 0) + stamp - began[1]
                step = open_steps.pop(block.get("tool_use_id"), None)
                if step is not None:
                    step["done"] = True
                    if step["startMs"] is not None and stamp is not None:
                        step["ms"] = stamp - step["startMs"]
                if block.get("is_error"):
                    errors += 1
                    is_blocked = "Blocked" in _text(block.get("content"))[:120]
                    blocked += 1 if is_blocked else 0
                    if step is not None:
                        step["error"], step["blocked"] = not is_blocked, is_blocked
            continue
        if kind != "assistant":
            continue
        model = message.get("model") or model
        stop = message.get("stop_reason") or stop
        usage = message.get("usage") or {}
        turns += 1
        last_out = usage.get("output_tokens", 0)
        out_tokens += last_out
        fresh = usage.get("input_tokens", 0) + usage.get("cache_creation_input_tokens", 0)
        ctx = fresh + usage.get("cache_read_input_tokens", 0)
        cache_read += usage.get("cache_read_input_tokens", 0)
        cache_total += ctx
        for block in message.get("content") or []:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "thinking":
                thinking += 1
            elif block.get("type") == "text" and block.get("text", "").strip():
                narration = _clip(block["text"], NARRATION_CHARS)
                steps.append({"narration": narration})
            elif block.get("type") == "tool_use":
                name = block.get("name")
                tools[name] = tools.get(name, 0) + 1
                last_tool, last_summary = name, _summary(block.get("input"))
                if stamp is not None and block.get("id"):
                    opened[block["id"]] = (name, stamp)
                step = {"n": sum(tools.values()), "tool": name, "summary": last_summary, "startMs": stamp,
                        "ms": None, "done": False, "error": False, "blocked": False}
                steps.append(step)
                if block.get("id"):
                    open_steps[block["id"]] = step
    done = finished is not None
    end = last if done else now_ms
    task = _task(rows)
    return {
        "id": started["agentId"], "label": started.get("label"), "phase": started.get("phase"),
        "state": "done" if done else "running", "model": model, "effort": effort,
        "durationMs": end - first if first is not None and end is not None else None,
        "turns": turns, "toolCalls": sum(tools.values()), "tools": tools, "toolMs": tool_ms,
        "lastTool": last_tool, "lastToolSummary": last_summary,
        "errors": errors, "blocked": blocked, "thinkingTurns": thinking, "stopReason": stop,
        "cacheHit": round(cache_read / cache_total, 3) if cache_total else None,
        "narration": narration, "prompt": _clip(task, PROMPT_CHARS), "task": task,
        "steps": _latest_steps(steps), "stepsTotal": sum(tools.values()),
        "result": _clip(started.get("resultText"), RESULT_CHARS) if done else None,
        # The run reports an agent's tokens as its latest turn's full context plus that turn's output.
        "tokens": ctx + last_out, "outTokens": out_tokens,
    }


def _latest_steps(steps):
    """The trail from the STEP_CAP-th newest tool call on, with narration kept where it fell."""
    seen = 0
    for i in range(len(steps) - 1, -1, -1):
        if "tool" in steps[i]:
            seen += 1
            if seen == STEP_CAP:
                return steps[i:]
    return steps


def _script(run_dir):
    """Name and text of the workflow script written for this run, or (None, None)."""
    scripts = Path(run_dir).parents[2] / "workflows" / "scripts"
    for found in scripts.glob("*-%s.js" % Path(run_dir).name):
        try:
            return found.name, found.read_text(encoding="utf-8")[:SCRIPT_CHARS]
        except OSError:
            return found.name, None
    return None, None


def read_run(run_dir, now=None):
    """Agents and phases of a workflow run in launch order, or None when there is no journal yet."""
    if not run_dir:
        return None
    entries = _lines(Path(run_dir) / "journal.jsonl")
    if not entries:
        return None
    now_ms = int((now if now is not None else time.time()) * 1000)
    finished = {}
    for row in entries:
        if row.get("type") == "result" and row.get("agentId"):
            finished[row["agentId"]] = row.get("result")
    agents = []
    for row in entries:
        if row.get("type") == "started" and row.get("agentId"):
            done = row["agentId"] in finished
            agents.append(_agent(Path(run_dir), dict(row, resultText=_result_text(finished.get(row["agentId"]))
                                                     if done else None),
                                 row["agentId"] if done else None, now_ms))
    tasks = [agent.pop("task") for agent in agents]
    for agent, title in zip(agents, titles_for(agents, tasks)):
        agent["title"] = title
        agent["titleIsLabel"] = title == label_title(agent["label"])
    phases = []
    for agent in agents:
        if agent["phase"] and agent["phase"] not in phases:
            phases.append(agent["phase"])
    name, script = _script(run_dir)
    return {"runId": Path(run_dir).name, "agents": agents, "phases": phases, "scriptName": name, "script": script}


def project_dir_for(workspace, session_id=None, root=None):
    """The Claude Code project directory holding a workspace's sessions: the one containing session_id
    when given and found, else the directory named after the workspace path."""
    base = root or PROJECTS
    if session_id:
        for found in base.glob("*/%s" % session_id):
            if found.is_dir():
                return found.parent
    return base / re.sub(r"[^A-Za-z0-9]", "-", str(workspace))


def run_name(run_dir):
    """The workflow name from the run's script file (<name>-wf_<id>.js), or None."""
    scripts = Path(run_dir).parents[2] / "workflows" / "scripts"
    suffix = "-%s.js" % Path(run_dir).name
    for found in scripts.glob("*" + suffix):
        return found.name[:-len(suffix)]
    return None


def list_runs(project_dir, limit=RUNS_LIMIT):
    """Past workflow runs under a project directory, newest activity first. Reads only each run's journal
    and script file name, never its agent transcripts, so listing stays fast with many runs."""
    runs = []
    for run in Path(project_dir).glob("*/subagents/workflows/wf_*"):
        journal = run / "journal.jsonl"
        updated = _mtime(journal)
        if updated:
            runs.append((updated, run))
    runs.sort(key=lambda pair: pair[0], reverse=True)
    out = []
    for updated, run in runs[:limit]:
        started = done = 0
        try:
            with open(run / "journal.jsonl", "r", encoding="utf-8") as handle:
                for line in handle:
                    try:
                        kind = json.loads(line).get("type")
                    except (ValueError, AttributeError):
                        continue
                    started += kind == "started"
                    done += kind == "result"
        except OSError:
            continue
        out.append({
            "runId": run.name, "runDir": str(run), "sessionId": run.parents[2].name,
            "name": run_name(run), "agents": started, "done": done,
            "startedAt": int(_created(run) * 1000), "updatedAt": int(updated * 1000),
        })
    return out


def resolve_run(run_dir, root=None):
    """run_dir as a Path when it names a workflow run directory under the projects root, else None."""
    try:
        path = Path(run_dir).resolve()
        base = (root or PROJECTS).resolve()
    except (OSError, TypeError, ValueError):
        return None
    if not path.name.startswith("wf_") or base not in path.parents or not path.is_dir():
        return None
    return path
