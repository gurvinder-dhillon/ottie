# Roadmap and issue tooling

The roadmap in `docs/sdlc/roadmap.html` and the GitHub issues are generated from one spec, so they stay in step (one roadmap ID per issue).

| File                | What it does                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `issues_spec.py`    | The spec: every roadmap item with its goal, acceptance checks, proof, links, areas, dependencies and reuse pointers.     |
| `apply_issues.py`   | Creates new issues and rewrites existing ones from the spec. Dry run by default.                                         |
| `verify_issues.py`  | Checks that GitHub matches the spec (titles, milestones, labels, dependencies, no stale bodies).                         |
| `gen_roadmap.py`    | Writes `docs/sdlc/roadmap.html` from the spec and the open or closed state of each issue.                                |
| `issues_state.json` | Maps roadmap IDs of issues created by the tool to their numbers. Committed, so every maintainer creates each issue once. |

Requires Python 3.11+ (standard library only) and an authenticated `gh` CLI.

```bash
python3 scripts/roadmap/apply_issues.py                               # dry run: what would change
python3 scripts/roadmap/apply_issues.py --apply --only=PH0-T19        # create new issues, rewrite only these
python3 scripts/roadmap/verify_issues.py                              # GitHub matches the spec
python3 scripts/roadmap/gen_roadmap.py && node scripts/check-docs.mjs # regenerate the roadmap page
```

Rules:

- Always pass `--only` when rewriting, so edits other people made to unrelated issues are kept. The tool never changes whether an issue is open or closed, and it keeps checkboxes that were ticked on GitHub.
- No time or effort estimates (the docs check enforces this on the roadmap).
