# Input-time transformation implementation — first batch

> **实现方案已被取代（2026-12-05）**：本文档描述的是 `prototype/` 中基于 ProseMirror/Milkdown 的实现。新编辑器改用 CodeMirror 6 单一原文模型（见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)），本文记录的 Typora 行为结论仍然有效。

Date: 2026-12-02  
Implementation: `prototype/src/lib/inputTransformations.ts`, `prototype/src/HybridEditor.tsx`  
Browser coverage: `prototype/scripts/smoke-test.mjs`  
Behavior reference: [R04 input-time transformation matrix](r04-input-transform-matrix.md)

## 1. Baseline measurement

Before this milestone, Milkdown/Crepe already transformed several constructs but did not match the R04 behavior in important visible cases:

| Area | Milkdown baseline | Typora/R04 target |
|---|---|---|
| ATX heading | `# test` became a heading before Enter | remains literal while editing; converts on Enter |
| Bullet list source | typed `- item` serialized as `* item` | preserves `-` for hyphen input |
| Horizontal rule | typed `---` became HR immediately and serialized as `***` | Enter-boundary behavior; hyphen source spelling |
| Markdown link | `[link](url)` stayed literal escaped text | complete closing `)` creates structured link |
| Markdown image | `![alt](src)` stayed literal escaped text | complete image syntax creates image object |
| Inline bold/italic/code/strike | already transformed live | matches R04 direction |
| Quote/ordered/task prefix | already transformed live | matches R04 direction |

## 2. Implemented behavior

### 2.1 Enter-boundary block transformation

The native Milkdown heading and horizontal-rule input rules are disabled and replaced with a custom Enter-boundary plugin.

Implemented:

- `# test` through `###### test` remain literal paragraph text before Enter.
- Pressing Enter at the end of that paragraph converts it into the corresponding heading level and then allows the normal Enter/split behavior to continue.
- `---` after an existing top-level paragraph remains literal before Enter.
- Pressing Enter converts it into a horizontal rule and places the caret in a following empty paragraph.

This directly validates the R04 architectural conclusion that Enter is a structural boundary operation rather than an ordinary newline.

### 2.2 Inline Markdown link input rule

A custom input rule recognizes a complete simple Markdown link when the closing `)` is typed:

```markdown
[link](docs/x.md)
```

It replaces the raw delimiter text with the label text carrying Milkdown's link mark. The transaction clears stored marks and places the caret after the link so following text does not accidentally become part of the link label.

### 2.3 Image input rule registration

Milkdown CommonMark exports an image input rule but does not register it in the composed CommonMark input-rule list used by Crepe. The prototype now registers it explicitly, so simple typed image syntax becomes a structured inline image object:

```markdown
![alt](img.png)
```

### 2.4 Serializer spelling for new content

The serializer is configured to use hyphen-oriented Markdown spelling for newly created content:

- bullet lists serialize as `- item` rather than `* item`;
- horizontal rules serialize as `---` rather than `***`.

This does not rewrite untouched existing files because canonical source preservation still reuses exact source slices for clean blocks.

## 3. Verified behavior

The browser smoke suite now verifies:

1. typed ATX heading remains literal before Enter;
2. typed ATX heading converts on Enter;
3. typed Markdown link and image become structured inline objects;
4. typed link and image serialize back with exact Markdown delimiters;
5. typed horizontal rule remains literal before Enter;
6. typed horizontal rule after a paragraph converts on Enter;
7. horizontal rule serializes as `---`;
8. bullet list serializes as `- item`.

Full verification at commit time:

```text
npm test       — 11/11 unit tests passed
npm run lint   — passed
npm run build  — passed
npm run smoke  — PASS, including the new input transformation assertions
```

## 4. Current limitations and intentional deviations

1. **YAML front matter is not implemented.** At document start, `---` remains a literal paragraph on Enter instead of opening a YAML editing surface. This is deliberate fallback behavior until a front-matter node exists.
2. **Bullet marker style is uniform for new lists.** Newly typed `* item` or `+ item` currently serialize as `- item`. Existing file source is still preserved by canonical identity, but new-list marker metadata is future work.
3. **The link input rule is intentionally simple.** It supports plain label text and URLs without spaces/title syntax; nested formatted labels and titles are not yet handled.
4. **Image upload/path behavior is separate.** This milestone only handles typed syntax; R10 path strategy and image lifecycle remain future implementation work.
5. **Autolink, emoji, footnotes, highlight, subscript, superscript, and autopairing are not implemented.**
6. **Table typing behavior is still Milkdown-native.** The R04 table input mismatch has not been custom-mapped yet.
7. **Literal syntax may require escaping in serialized Markdown.** A paragraph that intentionally remains literal `# test` or `---` must serialize with escapes (`\#`, `\---`) to preserve paragraph semantics; canonical preservation can avoid this only when the source block was already present and untouched.

## 5. Architectural significance

This milestone is small but important: the prototype no longer merely accepts Milkdown's default input behavior. It now has an explicit input-transformation layer where Typora-compatible or intentionally divergent rules can be implemented independently.

That layer is also compatible with the product direction: Typora behavior is the baseline, but individual rules can be changed or extended without copying Typora internals.
