"""Checks goal doc parsing, the bot-to-agent join, ordering, and the first prompt (bots.py)."""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import bots  # noqa: E402

GOAL = """# Ship the finder

One line.

- Created: 2026-12-01T10:00
- Updated: 2026-12-02T10:00
- Tags: hyperagent
- Status: Active
- Agent: finder
- Related: [x](../work/x.md)

---

## Goal

Text with - [ ] a fake milestone inside prose.

## Milestones

- [x] First - done when one
- [X] Second - done when two
- [ ] Third - done when three
- [ ] Fourth - done when four

## Check-ins

### 2026-12-01

- Next: something

### 2026-12-03 (later)

- Moved: more

## Report

### 2026-12-09 is not a check-in
"""


def assert_eq(actual, expected, label):
    if actual != expected:
        print("FAIL %s: expected %r, got %r" % (label, expected, actual))
        sys.exit(1)


def goal_doc(folder, slug, status, agent=None, title=None):
    text = GOAL.replace("- Status: Active", "- Status: " + status).replace("# Ship the finder", "# " + (title or slug))
    text = text.replace("- Agent: finder\n", "- Agent: %s\n" % agent if agent else "")
    (folder / (slug + ".md")).write_text(text, encoding="utf-8")


def definition(name, backend="claude-code"):
    return {"name": name, "backend": backend}


def main():
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / ".hyperspace" / "goals"
        folder.mkdir(parents=True)
        (folder / "ship-the-finder.md").write_text(GOAL, encoding="utf-8")

        goal = bots.read_goal(folder / "ship-the-finder.md")
        assert_eq(goal["title"], "Ship the finder", "title")
        assert_eq(goal["status"], "Active", "status")
        assert_eq(goal["agent"], "finder", "agent")
        assert_eq((goal["done"], goal["total"]), (2, 4), "milestone counts ignore prose outside Milestones")
        assert_eq(goal["next"], "Third - done when three", "next open milestone")
        assert_eq(goal["checkin"], "2026-12-03", "latest check-in, Report headings ignored")

        goal_doc(folder, "plain-goal", "Active")
        goal_doc(folder, "paused-bot", "Paused", agent="finder", title="A paused bot")
        goal_doc(folder, "done-bot", "Done", agent="finder", title="A done bot")
        goal_doc(folder, "ghost-bot", "Active", agent="ghost", title="Z ghost bot")
        goal_doc(folder, "kiro-bot", "Active", agent="kiro-only", title="Y kiro bot")
        (folder / "_index.md").write_text("# Index\n\n- Agent: finder\n", encoding="utf-8")

        defs = [dict(definition("finder"), color="orange"), definition("kiro-only", "kiro")]
        listed = bots.list_bots(folder, defs, "claude-code")
        colors = {b["slug"]: b["color"] for b in listed}
        assert_eq((colors["ship-the-finder"], colors["ghost-bot"]), ("orange", ""), "bot carries its agent's color")
        assert_eq([b["slug"] for b in listed],
                  ["ship-the-finder", "kiro-bot", "ghost-bot", "paused-bot", "done-bot"],
                  "plain goals and _ files skipped; active first, then paused, then done")
        reasons = {b["slug"]: b["unavailable"] for b in listed}
        assert_eq(reasons["ship-the-finder"], "", "a known claude agent can open")
        assert_eq(reasons["ghost-bot"], "No agent definition named ghost", "unknown agent")
        assert_eq(reasons["kiro-bot"], "kiro-only is a kiro agent; this backend runs claude-code agents", "wrong backend")

        none_backend = bots.list_bots(folder, defs, None)
        assert_eq(none_backend[0]["unavailable"], "This backend cannot run a custom agent in a tab", "backend without tab agents")
        assert_eq(bots.list_bots(Path(tmp) / "missing", defs, "claude-code"), [], "missing goals folder")

        prompt = bots.first_prompt(listed[0], tmp)
        if ".hyperspace/goals/ship-the-finder.md" not in prompt or "next open milestone" not in prompt:
            print("FAIL first prompt names the goal doc and asks for the next milestone: %r" % prompt)
            sys.exit(1)
        if "Approval mode" in prompt:
            print("FAIL first prompt carries no approval line by default: %r" % prompt)
            sys.exit(1)
        skipped = bots.first_prompt(listed[0], tmp, skip_approval=True)
        assert_eq(skipped.splitlines()[-1], "Approval mode: skip - the Operator pre-approved drafts for this session.",
                  "skip_approval appends the exact approval line")
        assert_eq(skipped.startswith(prompt), True, "skip_approval keeps the default prompt")
        assert_eq(goal["standing"], False, "no Standing line is not standing")

        standing_text = GOAL.replace("- Status: Active\n", "- Status: Active\n- Standing: yes\n").replace("- [ ] ", "- [x] ")
        (folder / "hunt.md").write_text(standing_text, encoding="utf-8")
        hunt = bots.read_goal(folder / "hunt.md")
        assert_eq((hunt["standing"], hunt["next"]), (True, ""), "standing goal with every setup milestone ticked")
        cycle = bots.first_prompt(hunt, tmp)
        if "standing goal" not in cycle or "Each cycle" not in cycle or "next open milestone" in cycle:
            print("FAIL a standing goal with no open milestone asks for one cycle: %r" % cycle)
            sys.exit(1)
        hunt["next"] = "Setup - done when set"
        if "next open milestone" not in bots.first_prompt(hunt, tmp):
            print("FAIL a standing goal with an open setup milestone works the milestone first")
            sys.exit(1)

    for slug, ok in [("ship-the-finder", True), ("../secrets", False), ("a/b", False), ("", False), (None, False), ("Caps", False)]:
        assert_eq(bots.valid_slug(slug), ok, "valid_slug(%r)" % slug)

    print("bots: ok")


if __name__ == "__main__":
    main()
