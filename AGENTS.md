# AGENTS.md

## Direction

- Read `docs/adr/0001-desktop-stack-and-product-direction.md`, `docs/development-guide.md` (conventions, Definition of Done), and `docs/roadmap.md` (current milestone and tasks) first. The product is a writing-first workbench for technical writers: Tauri 2 + Rust backend + React + TypeScript + CodeMirror 6, macOS first.
- Decisions that change architecture, stack, data formats, or licensing must be written as a new `docs/adr/NNNN-*.md` and approved by the project owner before implementation.
- Docs marked "已被取代" / "实现已冻结" are history. Do not extend `core/`, `platform/macos-spike/`, or `prototype/`; `prototype/` is a behavior reference only.

## Clean-room boundary

Never copy Typora code, themes, icons, text assets, license or activation logic. Use the behavior specs (R03–R10 in `docs/`, `spec/`, `fixtures/`, `evidence/`) and write code independently.

## App (`app/`)

```sh
cd app
npm install
npm run lint            # oxlint
npm run format:check    # prettier (write: npm run format)
npm test                # vitest
npm run build           # tsc + vite
npm run tauri build -- --debug
cd src-tauri && cargo fmt --check && cargo clippy && cargo test
```

- Business code imports system capabilities only from `src/platform/`, never `@tauri-apps/*` directly.
- Never hard-code shortcuts (no ad-hoc `keydown` handlers or literal key combos in `keymap.of`). Register a command and bind it through the keymap table in `src/commands/` (design: ADR 0002).
- The CodeMirror document is the Markdown source; hybrid mode is decorations only. Never introduce a second text model.
- No per-keystroke whole-document work (`doc.toString()`, full-tree walks, React re-renders). Respect the performance budget in ADR 0001 §6.
- File access goes through Rust commands that only touch paths the user granted via a dialog.

## Agent rules

- Do not make ADR-level decisions; stop and present options to the owner.
- Tasks are GitHub Issues (template in `.github/ISSUE_TEMPLATE/task.md`); one branch and one pull request per Issue, never push to `main`, never merge your own pull request. See `docs/development-guide.md` §11.
- Work on roadmap tasks with explicit acceptance criteria; stop when done. Do not spawn open-ended "phases", gates, or evidence-matrix documents.
- Spikes answer one question within a time box; record the decision in the ADR or roadmap.
- Never weaken security settings (npm config, CSP, path grants) to make builds or tests pass.
- Report what changed, how it was verified, and what could not be verified.
- Reviewing pull requests: follow `docs/review-guide.md` (steps, checklist, evidence, merge rules). Developers self-check against its checklist before opening a PR.
- GUI behavior that automated tests cannot cover is listed in `docs/manual-test-plan.md` (setup, dev env vars, data locations, cases, report format). Add cases there when you ship UI that needs manual verification.

## Dependencies

- Prefer versions published at least 7 days ago; pin exact versions; commit `app/package-lock.json` and `app/src-tauri/Cargo.lock`.
- Permissive licenses only (MIT, Apache-2.0, BSD, ISC, CC0-1.0, public domain). No source-available or paid-for-production libraries.
  Approved exceptions: `elkjs` (EPL-2.0, transitive via `mermaid`, lazy-loaded) and `libgit2` (`GPL-2.0-only WITH GCC-exception-2.0` linking exception, via Rust `git2` / `libgit2-sys`, ADR 0023); see `docs/development-guide.md` §7. Any new exception needs owner approval.
- npm 12 runs with git dependencies disabled. Do not change npm security settings to work around install failures.
