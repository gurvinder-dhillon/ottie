import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
from issues_spec import CLOSE, MILESTONES, I  # noqa: E402

state = json.load(open(os.path.join(os.path.dirname(__file__), "issues_state.json")))
out = subprocess.run(
    [
        "gh",
        "issue",
        "list",
        "-R",
        "gurvinder-dhillon/taskwright",
        "--state",
        "all",
        "--limit",
        "200",
        "--json",
        "number,title,state,labels,milestone,body",
    ],
    capture_output=True,
    text=True,
    check=True,
).stdout
gh = {i["number"]: i for i in json.loads(out)}
problems = []
for x in I:
    n = x["num"] or state[x["key"]]
    g = gh.get(n)
    if not g:
        problems.append(f"{x['key']}: #{n} missing")
        continue
    exp_title = f"{x['key']}: {x['title']}"
    if g["title"] != exp_title:
        problems.append(f"#{n} title {g['title']!r}")
    if (g["milestone"] or {}).get("title") != MILESTONES[x["phase"]]["title"]:
        problems.append(f"#{n} milestone {g['milestone']}")
    labels = {label["name"] for label in g["labels"]}
    phase = "phase: gate" if x["phase"] == "gate" else f"phase: {x['phase']}"
    exp = {phase, f"type: {x['kind'] or 'task'}"} | {f"area: {a}" for a in x["areas"]}
    if labels != exp:
        problems.append(f"#{n} labels {sorted(labels)} != {sorted(exp)}")
    if "Being written" in g["body"] or "PLAN.md" in g["body"]:
        problems.append(f"#{n} stale body")
    for d in x["deps"]:
        dn = next(i for i in I if i["key"] == d)
        dn = dn["num"] or state[d]
        if f"#{dn} ({d})" not in g["body"]:
            problems.append(f"#{n} missing dep link #{dn} ({d})")
for n in CLOSE:
    if gh[n]["state"] != "CLOSED":
        problems.append(f"#{n} should be closed")
open_ = [i for i in gh.values() if i["state"] == "OPEN"]
closed_spec = [x["key"] for x in I if gh.get(x["num"] or state[x["key"]], {}).get("state") == "CLOSED"]
stray = [i["number"] for i in open_ if not re.match(r"^(G-[SD]\d\d|PH\d-T\d\d): ", i["title"])]
if stray:
    problems.append(f"open issues without a roadmap id: {stray}")
print(
    f"open={len(open_)} closed={sum(1 for i in gh.values() if i['state'] == 'CLOSED')} "
    f"spec={len(I)} done-in-spec={closed_spec}"
)
print("PROBLEMS:\n  " + "\n  ".join(problems) if problems else "all issues match the spec")
