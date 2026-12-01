# Typora R10 — Image insertion and resource-path behavior

Date: 2026-12-01  
Target: Typora macOS 1.14.16 (build 7791)  
Method: REA-led controlled runtime probes using independently generated PNG fixtures, Markdown path variants, clipboard data/file-reference probes, image context-menu operations, accessibility inspection, saved-Markdown comparison, filesystem checks, and screenshots.

Clean-room boundary: this document records externally visible behavior for independent implementation. It does not copy Typora implementation, assets, upload integrations, or proprietary code.

## 1. Evidence artifacts

- Raw machine-readable probe results: `evidence/r10-image-results.json`
- Selected compressed visual evidence: `evidence/r10-selected-screenshots/`
- Generated local test images used during probes: independent red PNG fixtures under the temporary probe folder, not copied Typora assets

Validity notes:

1. Loading/path probes were not edited before saving, so byte-identical saved source only proves preservation, not normalization.
2. Clipboard probes distinguish two different pasteboard inputs: actual PNG image data and a file reference/URL. They have different behavior and must not be conflated.
3. Copy/move operations were tested with local files and save-panel targets inside the document's `assets/` folder. Other preference configurations may change path policy.
4. Upload behavior was not tested because it involves external service configuration; only its menu presence is recorded.

## 2. Executive conclusions

1. Existing local images render as image objects for relative paths, absolute paths, `file://` URLs, raw paths containing spaces, percent-encoded paths, and angle-bracketed paths containing spaces.
2. A missing local image does not render as a normal image object. Typora exposes a broken-image indicator and keeps the Markdown-ish source visibly expanded even when the construct is not active.
3. Clicking/focusing an image expands the source syntax above/around the image and exposes image-specific actions.
4. Pasting actual image data is different from pasting an image file reference:
   - image data was written to `~/Library/Application Support/typora-user-images/` with a timestamped filename;
   - a file reference inserted a link to the original absolute file path without copying it.
5. Both paste forms wrote absolute paths into Markdown in the controlled default configuration.
6. `Copy Image to…` copied the image bytes and rewrote the Markdown destination to the absolute target path, even when the original source path was relative and the target was inside the document's `assets/` directory.
7. `Rename or Move Image to…` warns that the original image file will be deleted, then moves the file and rewrites the Markdown destination to the absolute target path.
8. Typora's default tested behavior therefore does **not** preserve or prefer relative paths for these image-management operations. A clone should treat this as a configurable policy and may intentionally choose safer project-relative behavior.

## 3. Markdown path/loading matrix

| ID | Input form | Runtime observation | Saved source | Confidence |
|---|---|---|---|---|
| R10I-01 | `![示例](assets/red.png)` | image object with alt `示例`, resolved as local file URL | unchanged | high |
| R10I-02 | `![missing](assets/nope.png)` | no normal image object; broken-image indicator plus expanded source text | unchanged | high |
| R10I-03 | absolute POSIX path `/Users/.../red.png` | image object rendered | unchanged | high |
| R10I-04 | `file:///Users/.../red.png` | image object rendered | unchanged | high |
| R10I-05 | percent-encoded space `assets/my%20image.png` | image object rendered; accessibility URL preserves percent encoding | unchanged | high |
| R10I-06 | raw space `assets/my image.png` | image object rendered and resolved to `my%20image.png` | unchanged | high |
| R10I-07 | angle-bracketed `<assets/my image.png>` | image object rendered and resolved to `my%20image.png` | unchanged | high |
| R10I-08 | title syntax `![alt](assets/red.png "title here")` | image rendered; accessibility exposes title as help/tooltip metadata | unchanged | high |
| R10I-09 | HTML `<img src="assets/red.png" width="48" alt="htmlalt">` | image rendered with HTML alt | unchanged | high |
| R10I-10 | inline image inside a sentence | image rendered inline | unchanged | high |
| R10I-11 | reference-style image `![ref][img]` plus `[img]: assets/red.png` | image rendered; reference definition became structured metadata row | unchanged | high |

Important nuance: raw spaces were accepted in the tested build even though many Markdown implementations require encoding or angle brackets. A clone that aims for Typora-compatible editing should accept raw-space local paths, while still serializing portable Markdown when interoperability is preferred.

## 4. Focus/expansion behavior

For an existing image, clicking the image caused the source form to become visible:

```markdown
![示例](assets/red.png)
```

Accessibility exposed nested editable text containing:

- a private image marker glyph;
- `![示例](` source text;
- the path `assets/red.png` as a distinct editable/static span;
- the closing `)`;
- the rendered image object.

Evidence: `existing-relative-focused.jpg`.

For a missing image, accessibility exposed a different broken-image marker and the source/path text even without explicit activation. Evidence: `missing-relative.jpg`, `R10I-02`.

Implementation implication: an image is both an inline semantic object and an expandable source-range object. The document model needs hidden delimiter/path spans just like links and emphasis, plus a resource-resolution state.

## 5. Context-menu and command inventory

Right-clicking a rendered image exposed image-specific commands:

- Open Image Location…
- Copy Image to…
- Rename or Move Image to…
- Upload Image
- Zoom Image
- Switch Image Syntax
- Delete Image File
- Copy Image Content
- Save Image As…

Evidence: `image-context-menu.jpg`; accessibility also exposed Zoom percentages and Markdown/HTML syntax switching in the Image menu.

Only Copy, Rename/Move, and visual/menu presence were exercised in R10. Upload, Delete Image File, Save Image As, Zoom, and syntax switching remain behavior-unknown beyond their visible commands.

## 6. Clipboard insertion behavior

### 6.1 Pasting actual PNG image data

Probe: put PNG data for the generated red image on the macOS pasteboard, open an empty document, press Cmd+V.

Observed Markdown:

```markdown
![image-20261201055652501](/Users/devin/Library/Application Support/typora-user-images/image-20261201055652501.png)
```

Filesystem observation:

- created `~/Library/Application Support/typora-user-images/image-20261201055652501.png`;
- written file size was 311 bytes while the original PNG data was 157 bytes;
- the output appears to be a re-encoded representation rather than a byte-identical copy of the original PNG data.

Evidence: `paste-image-data-focused.jpg`, `R10C-01`.

Interpretation: image-data paste is a resource-import operation, not just insertion of a reference. The default tested location is application support, and the serialized link is absolute.

### 6.2 Pasting an image file reference

Probe: put a POSIX file URL for `assets/red.png` on the pasteboard, open an empty document, press Cmd+V.

Observed Markdown:

```markdown
![red](/Users/devin/repos/typora-ui-demo/assets/red.png)
```

Observations:

- no copy was made;
- alt text used the basename without extension (`red`);
- path was absolute.

Evidence: `paste-file-url-focused.jpg`, `R10C-02`.

Implementation implication: paste handling must inspect pasteboard types and branch: image data import, file reference insertion, HTML/text conversion, or plain text.

## 7. Copy Image to… behavior

Probe: choose `Copy Image to…` from the image context menu and save as `copied-red.png` / `copied-relative.png` in the document `assets/` folder.

Observed:

- target file existed after operation;
- copied file size matched the source file exactly in the tested copy case;
- Markdown destination was rewritten to the absolute target path;
- this happened even when the original Markdown used relative `assets/red.png` and the copy target was also inside the same relative assets directory.

Example after operation:

```markdown
![rel](/Users/devin/repos/typora-ui-demo/assets/copied-relative.png)
```

Evidence: `copy-image-to-after-save-panel.jpg`, `R10M-01`.

## 8. Rename or Move Image to… behavior

Probe: choose `Rename or Move Image to…` for `assets/move-source.png` and save target as `assets/moved-target.png`.

Typora first displayed a warning approximately meaning:

> Move image will delete the image file at original path, are you sure to continue?

After confirmation:

- `move-source.png` no longer existed;
- `moved-target.png` existed;
- Markdown destination was rewritten to the absolute target path.

Result:

```markdown
![move](/Users/devin/repos/typora-ui-demo/assets/moved-target.png)
```

Evidence: `rename-move-warning.jpg`, `R10M-02`.

Implementation implication: this is a destructive filesystem operation and requires explicit confirmation, undo/error handling, and careful treatment of references from other documents.

## 9. Typing image syntax

Typing complete image syntax for an existing file produced a semantic image object. While the caret remained inside the construct, Typora showed the expanded syntax and exposed the small image-action popup. Saved source remained:

```markdown
![alt](assets/red.png)
```

Evidence: `typed-existing-focused.jpg`, `R10T-01`.

This connects R10 with R04/R05: image transformation is input-time semantic restructuring, but active constructs reveal source delimiters/path text.

## 10. Clean-room implementation requirements

A clone should model an image as a structured inline/block object roughly like:

```ts
interface ImageNode {
  type: 'image';
  alt: InlineNode[] | string;
  destination: string;
  title?: string;
  syntax: 'markdown' | 'html' | 'reference';
  referenceId?: string;
  htmlAttrs?: Record<string, string>;
  resolution: {
    kind: 'relative' | 'absolute' | 'file-url' | 'remote' | 'missing' | 'embedded';
    resolvedUrl?: string;
    exists?: boolean;
    originalPathText: string;
  };
  source?: SourceSpanInfo;
}
```

Required behavior for compatibility:

1. Resolve relative image paths against the containing document, not the process working directory.
2. Support absolute paths, file URLs, percent-encoded spaces, raw-space paths, angle-bracketed destinations, titles, HTML image syntax, and reference-style images.
3. Preserve unedited source exactly; do not normalize path syntax merely because the image was loaded.
4. Distinguish resource existence/loading state from parse validity.
5. Reveal source delimiters and destination text when the image object is active.
6. Keep image actions attached to the object: open location, copy/move resource, zoom, syntax conversion, copy content, save/delete.
7. Paste handling must branch by pasteboard type:
   - image data → import resource and insert link;
   - file reference → insert original file reference;
   - HTML/text → parse according to clipboard interoperability rules.
8. Resource copy/move operations must update the document reference and report filesystem errors.
9. Move/rename is destructive and needs confirmation.
10. Path rewriting policy should be explicit. Typora's tested default writes absolute paths after paste/copy/move, but a clone may prefer project-relative paths as an intentional product improvement.

## 11. Unknowns and future probes

- Drag-and-drop image insertion from Finder/browser.
- Menu-driven `Insert Image` and `Insert Local Images…` behavior.
- Preference-controlled image save locations and relative/root-path options.
- Upload Image behavior and upload-service integration.
- Delete Image File confirmation, trash behavior, and document rewrite.
- Zoom Image semantics: display-only zoom vs source width/height mutation.
- Switch Image Syntax Markdown/HTML conversion details.
- Save Image As behavior and whether it updates the document reference.
- Image alignment/caption/resize handles, if any.
- Remote image caching, broken network image states, and security policy.
- Behavior when multiple documents reference the same image file during rename/move/delete.
