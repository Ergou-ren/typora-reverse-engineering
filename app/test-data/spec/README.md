# Spec test data

- `spec-0.31.2.json` — CommonMark spec 0.31.2 examples, converted from
  `spec.txt` in the `commonmark-spec` npm package (v0.31.2), which vendors
  https://github.com/commonmark/commonmark-spec. License: CC-BY-SA 4.0.
- `gfm-extensions.json` — the tables / strikethrough / task-list-items /
  autolinks extension examples extracted from cmark-gfm's `test/spec.txt`
  (https://github.com/github/cmark-gfm, master). License: CC-BY-SA 4.0.

These files are **test data only** — nothing in `src/` imports them, so the
application bundle never includes them (verify with: they are outside
`src/`, and no import path references `test-data/`). They are inputs to
`src/modules/export/spec.test.ts` only.
