# GEMINI.md

This repository's agent instructions live in `AGENTS.md`. Read it first, then:

1. `docs/development-guide.md` — conventions, Definition of Done, merge request checklist.
2. `docs/roadmap.md` — current milestone.
3. The ADRs referenced by your task (`docs/adr/`). ADRs marked 已接受 are binding.
4. The GitHub Issue you were assigned — its acceptance criteria are the scope. Stop when they are met.

Workflow (owner decision, 2026-12-06):

- One branch per Issue: `feat/<issue-number>-<short-name>` or `fix/<issue-number>-<short-name>`, branched from the latest `main`.
- Open a pull request that links the Issue (`Closes #N`) and fills in `.github/pull_request_template.md` completely: what changed, how it was verified, what could not be verified.
- CI must pass. Do not merge your own pull request; it is reviewed first.
- Never push to `main` directly.
- If the Issue is ambiguous or requires an ADR-level decision (architecture, data formats, dependencies with non-permissive licenses, security settings), stop and ask in the Issue instead of deciding.
- UI changes that cannot be covered by automated tests need new cases in `docs/manual-test-plan.md`.
