---
name: pr-review
description: Review a pull request in this repository (e.g. "review 39", "看看 PR 39", "复审 39") following docs/review-guide.md, post the review on GitHub, and merge when every rule is satisfied.
argument-hint: "<PR number>"
---

Review pull request $ARGUMENTS in this repository.

1. Read `docs/review-guide.md` in full and follow it exactly: steps (section 2), checklist (section 3), evidence rules, comment format and merge rules. Also read `AGENTS.md` and the Issue the PR closes, plus the ADRs it cites.
2. If this is a re-review, find your previous review comment on the PR and review only the commits after it, plus whether each earlier "必须修改" item is resolved.
3. Verify evidence yourself (CI run head SHA and all three platforms, logs, screenshots, measurements) instead of trusting the PR description.
4. Stop and ask the owner before anything that needs an ADR-level decision, or when a claim of "负责人已确认" has no traceable source.
5. Post the review with `gh pr comment`. Merge only when every condition in section 2.5 holds, then run three-platform CI on `main`.
6. Report to the owner in Chinese, plain language: conclusion, what was checked, what must change or what they need to decide, links.
