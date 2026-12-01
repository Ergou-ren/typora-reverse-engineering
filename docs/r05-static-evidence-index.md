# Static evidence index for R05

Target resources inspected read-only. These are static facts about DOM/CSS architecture, not proof that every runtime path executes.

- `style/base-control.css` offset 4492: `.md-meta{display:none...}` — inline Markdown metadata/delimiters are hidden by default.
- `style/base-control.css` offset 4028: `.md-content{display:none...}` — inline metadata content such as link destinations is hidden by default.
- `style/base-control.css` offset 3465: `.md-empty .md-meta`, `.md-expand .md-content`, and `.md-expand .md-meta` become inline/visible — expanded inline elements reveal their metadata.
- `style/base-control.css` offset 3948: `.md-expand-on-selection .md-meta{display:inline}` — a selection-specific expansion class exists.
- `appsrc/main.js` offset 867559: strong/emphasis-like inline nodes are represented as wrapper spans with `md-inline`, `md-pair-s`, and `md-meta md-before` / `md-meta md-after` delimiter spans.
- `appsrc/main.js` offset 867787: emphasis uses the same paired metadata wrapper pattern.
- `appsrc/main.js` offset 868516: inline code uses the same paired metadata wrapper pattern, with whitespace included in delimiter metadata edge cases.
- `appsrc/main.js` offset 872326: links use `md-meta-i-c` plus `md-link`, with separate spans for `[`, `]`, destination/title content, and closing metadata.
- `appsrc/main.js` offset 120002 and nearby offsets 123645/123798: cursor/selection update logic removes `.md-expand` before recalculating the active element.
- `appsrc/main.js` offset 125137: calculated active inline element receives `.md-expand`, and its nearest block receives `.md-focus`.
- `appsrc/main.js` offsets 563681/564197: selection-oriented logic temporarily uses `.md-expand-on-selection` while expanding sentence/paragraph-like selections.
- `appsrc/main.js` offsets 109022-109270: inline math has its own `.md-inline-math.md-expand` behavior and click handling.
