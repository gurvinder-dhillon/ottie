import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
from issues_spec import EXIT_TESTS, PHASE_GOALS, PHASE_TITLES, I  # noqa: E402

state = json.load(open(os.path.join(os.path.dirname(__file__), "issues_state.json")))
out_path = (
    sys.argv[1]
    if len(sys.argv) > 1
    else os.path.join(os.path.dirname(__file__), "..", "..", "docs", "sdlc", "roadmap.md")
)
REPO = "https://github.com/gurvinder-dhillon/ottie/issues/"


def md_cell(s: str) -> str:
    return s.replace("|", "\\|").replace("<", "&lt;").replace(">", "&gt;")


def html_to_md_inline(s: str) -> str:
    """Converts light HTML tags used in issues_spec constants (PHASE_GOALS, EXIT_TESTS) to Markdown."""
    s = re.sub(r"<code>([^<]+)</code>", r"`\1`", s)
    s = re.sub(r"<strong>([^<]+)</strong>", r"**\1**", s)
    s = re.sub(r"<em>([^<]+)</em>", r"*\1*", s)
    s = re.sub(r"<ol>", "\n", s)
    s = re.sub(r"</ol>", "\n", s)
    s = re.sub(r"<li>", "\n1. ", s)
    s = re.sub(r"</li>", "", s)
    return s.strip()


def reuse_line(x: dict) -> str:
    if not x.get("refs"):
        return ""
    items = ", ".join(f"{md_cell(r[0].split(',')[0])} ({r[1]}, {r[2]})" for r in x["refs"])
    return f"<br />*Reuse:* {items}"


def links_cell(x: dict) -> str:
    return "—" if x["links"] in ("—", "") else x["links"].replace(" · ", ", ")


_issues = json.loads(
    subprocess.run(
        [
            "gh",
            "issue",
            "list",
            "-R",
            "gurvinder-dhillon/ottie",
            "--state",
            "all",
            "--limit",
            "300",
            "--json",
            "number,state",
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
)
CLOSED = {i["number"] for i in _issues if i["state"] == "CLOSED"}

rows_by_phase: dict[str, list[str]] = {}
for x in I:
    n = x["num"] or state[x["key"]]
    status = '<Badge type="info" text="Planned" />'
    if n in CLOSED:
        status = '<Badge type="tip" text="Done" />'
    elif x["key"] == "G-D01":
        status = '<Badge type="warning" text="Drafted" />'
    rows_by_phase.setdefault(x["phase"], []).append(
        f"| `{x['key']}` | **{md_cell(x['title'])}.** {md_cell(x['goal'])}{reuse_line(x)} "
        f"| {links_cell(x)} | [#{n}]({REPO}{n}) | {status} |"
    )

sections = []
for ph in ["gate", "0", "1", "2", "3", "4"]:
    kind_note = "" if ph in ("gate", "0", "1") else "*Epics: split into task issues when this phase starts.*\n\n"
    exit_label = "Gate exit" if ph == "gate" else f"Phase {ph} exit test (automated)"
    container = "info" if ph == "gate" else "tip"
    table_rows = "\n".join(rows_by_phase[ph])
    sections.append(
        f"## {PHASE_TITLES[ph]}\n\n"
        f"**Goal:** {html_to_md_inline(PHASE_GOALS[ph])}\n\n"
        f"{kind_note}"
        "| ID | Task | Linked | Issue | Status |\n"
        "| --- | --- | --- | --- | --- |\n"
        f"{table_rows}\n\n"
        f"::: {container} {exit_label}\n"
        f"{html_to_md_inline(EXIT_TESTS[ph])}\n"
        ":::\n"
    )

page = f"""---
title: "Phased Roadmap & Tasks"
---

<Badge type="info" text="Tier 3 · SDLC Delivery Plan" /> <Badge type="warning" text="No Time Estimates · Dependency & Exit-Test Driven" /> <Badge type="info" text="Tracked in GitHub Issues · one milestone per phase" />

# Phased Roadmap & High-Level Tasks

Ottie is built as a series of thin, working slices. Each phase ends with an **automated exit test** in CI (see [Testing & Proof](testing-and-proof.md)). Every task ID maps one-to-one to a GitHub issue, which holds the acceptance checks, the proof plan and the evidence.

```mermaid
flowchart LR
  G["Gate\\nSpikes & Decisions"] --> P0["Phase 0\\nWalking Skeleton"]
  P0 --> P1["Phase 1\\nDeveloper Alpha"]
  P1 --> P2["Phase 2\\nHealing PRs & Legacy Reach"]
  P2 --> P3["Phase 3\\nControl Plane & Unattended Ops"]
  P3 --> P4["Phase 4\\nEcosystem & Scale"]
```

*Each phase ships something usable and proves it with a CI exit test before the next begins.*

::: warning CI budget: macOS first, Windows rarely
The project was planned on the lowest GitHub plan, as a private repository (it is public since 2026-12-07, and the rules below still apply). Pull requests use only the cheap `ubuntu-latest` runner. Hosted macOS runners (10× minutes) are not used: macOS desktop tests run locally on the maintainer's Mac, with the test report and a screen recording attached (no self-hosted runners). Hosted Windows runners (2× minutes) run only when triggered by hand: **one** batched run in the Gate, and later only at budgeted checkpoints. That is why Phase 0's desktop target is macOS and Windows desktop arrives in Phase 1. See [Testing & Proof](testing-and-proof.md).
:::

{chr(10).join(sections)}
## Risks

| Risk | Mitigation |
| --- | --- |
| agent-desktop is young (first release 2026) and concentrated on one main maintainer | Spike G-S01 first; every driver sits behind the `DriverProvider` contract and the TCK, so it can be swapped (cua-driver, Terminator). |
| Tight CI budget and no Windows machine; Windows is the main RPA market | macOS first (free, local); Windows proven in rare, fully prepared, batched runs with uploaded artifacts. Options if budget changes: make the repo public (standard runners are free for public repos), or a cloud Windows VM. |
| Desktop reliability varies widely across legacy apps | Fixture apps in CI; screenshot fallback; "supported" only means covered by a test. |
| Healing becomes untrustworthy | Post-conditions required for any heal; production never rewrites lockfiles; heals go through reviewed pull requests; published benchmark. |
| Scope too broad for a small team | Strict phase exit tests; later-phase items stay as epics until their phase starts. |
| Licence contamination | Only permissive dependencies in core; copyleft tools only as optional out-of-process plugins. |
| Two-runtime friction for Python users | Kernel bundled in the wheel (spike G-S03); Python SDK ships in the first public release. |
"""

with open(out_path, "w", encoding="utf-8") as fh:
    fh.write(page)
print("rows", sum(len(v) for v in rows_by_phase.values()))
