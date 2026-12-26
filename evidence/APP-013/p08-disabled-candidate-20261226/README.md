# APP-013 / 3A / P08 / SA1 · Disabled candidate

This directory holds the 14 reviewed replacements from [the polling projection](../p08-polling-review-20261226/poll_projection.json). Resolve a backend-relative file from `tree/` if listed there and from the same backend commit otherwise. Use only in the disposable governance rehearsal. The original release files, application archive, operator paths and disabled binding are unchanged. No installer, external authority or session is supplied.

[Candidate verification](candidate.py) checks the exact inventory and bytes against the reviewed projection. [Dependency verification](links.py) checks 413 repository references across ten manifests. SDK inventories remain out of scope. The candidate requires the pinned local sources, Git history and runtime inputs in the focused backend worktree.

From the backend root run

```sh
/opt/homebrew/Cellar/python@3.14/3.14.2/Frameworks/Python.framework/Versions/3.14/bin/python3.14 -I -B -m unittest discover -s evidence/APP-013/p08-disabled-candidate-20261226
```

The paired governance review in `APP013_P08_SA1_COORDINATED_20261219/CANDIDATE_REVIEW.md` binds this directory to a specific Git commit, checks the application and runs the synthetic fixtures. Use that review for the result and its limits. Release DISABLED. AUTH_OUTCOME_UNKNOWN.
