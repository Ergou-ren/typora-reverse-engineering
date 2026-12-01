# Static evidence index for R06

Target resources inspected read-only. These are implementation-capability facts, not proof of exact runtime behavior.

- `appsrc/main.js` offset 402269: entering source mode calls CodeMirror `clearHistory()` after populating and focusing the source editor. Source-editor local history therefore does not by itself explain cross-mode undo.
- `appsrc/main.js` immediately after offset 402269: source mode `onSave` sets the CodeMirror document history `lastModTime` to 0, indicating save/time metadata is explicitly managed.
- `appsrc/main.js` offsets 40790-42253: editor operations construct command objects with separate `undo` and `redo` operation arrays; some operations also store cursor positions.
- `appsrc/main.js` offsets 54782, 57776, 96086, and 119798: document mutations are registered through a central editor undo manager rather than only through DOM or CodeMirror local history.
- `appsrc/main.js` offsets 114943-127243: rendering/brush operations can build selection undo state and execute it through the editor undo manager.
- `appsrc/main.js` offset 279762: document/window state restoration can include serialized source-editor content and source history (`srcHist`) in some paths; this is restoration behavior and should not be confused with ordinary mode switching.
- `appsrc/main.js` offsets 144505, 145109, 165803, 173560: some media/image operations append to the last registered undo command when they share a source operation, showing operation coalescing/association exists in at least some subsystems.
