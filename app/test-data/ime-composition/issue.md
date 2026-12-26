# TileBuilder.addComposition throws when a block replacement appears before the composing text at EOF

### Describe the issue

In a Markdown editor, we show a block's source while the cursor is inside it and replace the source with a preview when the cursor leaves. Starting an IME composition at the end of the document can move the cursor just past the block. Replacing the **previous** source range at that moment throws in `TileBuilder.addComposition`.

The reduced example starts with `abc` and the caret at 3. It simulates composition input by appending `中` to the active text node and moving the DOM selection to 4. The state field adds a block replacement covering `[0, 3)`, leaving the new character outside the replacement.

I expected the document to contain `abc中` with the caret at 4 and composition still active. Instead the update throws.

```text
TypeError: Cannot read properties of null (reading 'dom')
    at TileBuilder.addComposition
    at TileUpdate.run
```

This may be related to [#1724](https://code.haverbeke.berlin/codemirror/dev/issues/1724). In this case the composition starts at the end of a nonempty document, and the exception depends on adding a block replacement during composition.

### Environment

Reproduced on macOS 26.4 arm64 with Node 26.0.0, jsdom 27.4.0, `@codemirror/state` 6.7.6 and `@codemirror/view` 6.44.2 and 6.44.5. This is a synthetic DOM reproduction and needs no IME setup.

### Reproduction

Save the attached `repro.mjs` in an empty directory, then run

```sh
npm install --save-exact @codemirror/view@6.44.5 @codemirror/state@6.7.6 jsdom@27.4.0
node repro.mjs
node repro.mjs --map
```

The first run throws. The second exits successfully. It maps existing decorations during `input.type.compose` transactions and defers the new block replacement. With 6.44.5 jsdom also logs a CSS parsing warning in both runs.
