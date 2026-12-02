import html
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
    else os.path.join(os.path.dirname(__file__), "..", "..", "docs", "sdlc", "roadmap.html")
)
REPO = "https://github.com/gurvinder-dhillon/taskwright/issues/"


def md_inline(s):
    s = html.escape(s, quote=False)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    return re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)


def reuse_line(x):
    if not x.get("refs"):
        return ""
    items = ", ".join(f"{md_inline(r[0].split(',')[0])} ({r[1]}, {r[2]})" for r in x["refs"])
    return f"<br /><small><em>Reuse:</em> {items}</small>"


def links_cell(x):
    return "—" if x["links"] in ("—", "") else x["links"].replace(" · ", ", ")


_issues = json.loads(
    subprocess.run(
        [
            "gh",
            "issue",
            "list",
            "-R",
            "gurvinder-dhillon/taskwright",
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

rows_by_phase = {}
for x in I:
    n = x["num"] or state[x["key"]]
    status = '<span class="badge">Planned</span>'
    if n in CLOSED:
        status = '<span class="badge badge-green">Done</span>'
    elif x["key"] == "G-D01":
        status = '<span class="badge badge-amber">Drafted</span>'
    rows_by_phase.setdefault(x["phase"], []).append(
        f'          <tr><td><span class="id-tag">{x["key"]}</span></td>'
        f"<td><strong>{md_inline(x['title'])}.</strong> {md_inline(x['goal'])}{reuse_line(x)}</td>"
        f"<td>{links_cell(x)}</td>"
        f'<td><a href="{REPO}{n}">#{n}</a></td>'
        f"<td>{status}</td></tr>"
    )

sections = []
for ph in ["gate", "0", "1", "2", "3", "4"]:
    kind_note = (
        "" if ph in ("gate", "0", "1") else "<p><em>Epics: split into task issues when this phase starts.</em></p>\n"
    )
    exit_label = "Gate exit" if ph == "gate" else f"Phase {ph} exit test (automated)"
    cls = "callout" if ph == "gate" else "callout callout-success"
    sections.append(f'''    <h2>{PHASE_TITLES[ph]}</h2>
    <p><strong>Goal:</strong> {PHASE_GOALS[ph]}</p>
    {kind_note}<div class="table-wrap">
      <table>
        <thead><tr><th>ID</th><th>Task</th><th>Linked</th><th>Issue</th><th>Status</th></tr></thead>
        <tbody>
{chr(10).join(rows_by_phase[ph])}
        </tbody>
      </table>
    </div>
    <div class="{cls}">
      <div class="callout-title">{exit_label}</div>
      {EXIT_TESTS[ph]}
    </div>
''')

page = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Phased Roadmap &amp; Tasks — Taskwright Docs</title>
  <link rel="stylesheet" href="../assets/styles.css" />
</head>
<body data-root=".." data-page="sdlc/roadmap.html">
  <main class="content">
    <div class="doc-meta">
      <span class="badge badge-blue">Tier 3 · SDLC Delivery Plan</span>
      <span class="badge badge-amber">No Time Estimates · Dependency &amp; Exit-Test Driven</span>
      <span class="badge">Tracked in GitHub Issues · one milestone per phase</span>
    </div>

    <h1>Phased Roadmap &amp; High-Level Tasks</h1>
    <p class="lead">
      Taskwright is built as a series of thin, working slices. Each phase ends with an <strong>automated exit test</strong> in CI (see <a href="testing-and-proof.html">Testing &amp; Proof</a>). Every task ID maps one-to-one to a GitHub issue, which holds the acceptance checks, the proof plan and the evidence.
    </p>

    <div class="diagram-box">
      <div class="mermaid">
flowchart LR
  G["Gate\\nSpikes &amp; Decisions"] --> P0["Phase 0\\nWalking Skeleton"]
  P0 --> P1["Phase 1\\nDeveloper Alpha"]
  P1 --> P2["Phase 2\\nHealing PRs &amp; Legacy Reach"]
  P2 --> P3["Phase 3\\nControl Plane &amp; Unattended Ops"]
  P3 --> P4["Phase 4\\nEcosystem &amp; Scale"]
      </div>
      <div class="diagram-caption">Each phase ships something usable and proves it with a CI exit test before the next begins.</div>
    </div>

    <div class="callout callout-warn">
      <div class="callout-title">CI budget: macOS first, Windows rarely</div>
      The project runs on the lowest GitHub plan. Pull requests use only the cheap <code>ubuntu-latest</code> runner. Hosted macOS runners (10× minutes) are not used: macOS desktop tests run locally on the maintainer's Mac, with the test report and a screen recording attached (no self-hosted runners). Hosted Windows runners (2× minutes) run only when triggered by hand: <strong>one</strong> batched run in the Gate, and later only at budgeted checkpoints. That is why Phase 0's desktop target is macOS and Windows desktop arrives in Phase 1. See <a href="testing-and-proof.html">Testing &amp; Proof</a>.
    </div>

{chr(10).join(sections)}
    <h2>Risks</h2>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Risk</th><th>Mitigation</th></tr></thead>
        <tbody>
          <tr><td>agent-desktop is young (first release 2026) and concentrated on one main maintainer</td><td>Spike G-S01 first; every driver sits behind the <code>DriverProvider</code> contract and the TCK, so it can be swapped (cua-driver, Terminator).</td></tr>
          <tr><td>Tight CI budget and no Windows machine; Windows is the main RPA market</td><td>macOS first (free, local); Windows proven in rare, fully prepared, batched runs with uploaded artifacts. Options if budget changes: make the repo public (standard runners are free for public repos), or a cloud Windows VM.</td></tr>
          <tr><td>Desktop reliability varies widely across legacy apps</td><td>Fixture apps in CI; screenshot fallback; "supported" only means covered by a test.</td></tr>
          <tr><td>Healing becomes untrustworthy</td><td>Post-conditions required for any heal; production never rewrites lockfiles; heals go through reviewed pull requests; published benchmark.</td></tr>
          <tr><td>Scope too broad for a small team</td><td>Strict phase exit tests; later-phase items stay as epics until their phase starts.</td></tr>
          <tr><td>Licence contamination</td><td>Only permissive dependencies in core; copyleft tools only as optional out-of-process plugins.</td></tr>
          <tr><td>Two-runtime friction for Python users</td><td>Kernel bundled in the wheel (spike G-S03); Python SDK ships in the first public release.</td></tr>
        </tbody>
      </table>
    </div>

    <footer class="doc-footer">
      <a href="testing-and-proof.html">← Testing &amp; Proof</a>
      <a href="requirements/_template-prd.html">Next: PRD Template →</a>
    </footer>
  </main>
  <script src="../assets/app.js"></script>
</body>
</html>
"""
open(out_path, "w").write(page)
print("rows", sum(len(v) for v in rows_by_phase.values()))
