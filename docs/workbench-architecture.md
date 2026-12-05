# All-in-one workbench architecture direction

> **实现已冻结（2026-12-05）**：本文档描述的是 `prototype/` 中的 Electron 实现，该原型已冻结为行为参考。新应用的技术栈见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)。

Date: 2026-12-02
Status: product-direction milestone

## Product direction

The Typora-derived project is not intended to remain only a Markdown editor. The user-facing long-term target is an all-in-one workbench that may include modules such as:

- Markdown/document editing;
- calendar;
- todo/task list;
- integrated terminal;
- remote connections/SSH-style workflows;
- future user-defined modules.

Typora compatibility remains the first editing baseline, not the final product boundary.

## Architectural implication

Because the target is a workbench, the architecture should avoid making the Markdown editor own the whole application. Recommended layers:

1. **Document/editor core** — token-authoritative Markdown model, serialization, undo, structured editing behavior.
2. **Desktop shell** — Electron for the current iteration; owns windows, native menus, dialogs, filesystem permissions, process lifecycle.
3. **Workspace/module runtime** — independent modules such as editor, calendar, todo, terminal, remote connections; each module owns its state and UI surface.
4. **Service adapters** — filesystem, network, shell/terminal, remote transport, credential storage, indexing/search.
5. **Plugin boundary** — stable APIs for module registration, commands, workspace layout, shared documents, events, and permissions.

## Why Electron remains the pragmatic first shell

Typora itself uses a native/WebKit hybrid rather than Electron, but the target product is broader than Typora. Electron is currently the fastest path because it reuses the existing React/TypeScript/ProseMirror codebase and provides convenient access to Node ecosystems useful for terminal emulation, remote connections, filesystem operations, packaging, and future plugins.

This is not a permanent exclusion of Tauri or a native shell. Re-evaluate if binary size, memory use, security constraints, or native-platform fidelity become more important than development speed and ecosystem access.

## Near-term sequencing

1. Package a runnable unsigned macOS `.app`.
2. Constrain filesystem IPC to user-selected document/assets roots.
3. Introduce an explicit workspace/module registry instead of hard-coding future modules into the editor app.
4. Keep Markdown editing as the first module while preserving browser-based automation for the editor core.


## Implemented module-registry seed

`prototype/src/lib/workspaceModules.ts` now defines the first explicit workbench module registry. Markdown is the only active module; Calendar, Todo, Terminal, and Remote are declared as planned modules with capabilities. The current horizontal module strip is intentionally a navigation placeholder, not the final workspace layout.

The first activation boundary is now implemented: all registry modules are selectable, non-Markdown modules render placeholder workspace surfaces, and the Markdown editor remains mounted but hidden so its state survives module switching. The next architectural milestone should still replace hard-coded editor ownership in `App.tsx` with independently owned module renderers.


## First non-editor module: Todo

The Todo module is now a real independently owned React module under `prototype/src/modules/TodoModule.tsx`, rather than only a registry label. It supports adding, completing, deleting, and localStorage persistence across reloads. This is intentionally a minimal vertical slice: it proves that non-editor workbench modules can be activated without entangling them in the Markdown editor state.

Markdown has now also been moved into an independently owned module shape: `prototype/src/modules/MarkdownModule.tsx` owns the Markdown document state, file lifecycle, editor projections, assets integration, and debug inspector. `prototype/src/App.tsx` is now a much smaller workbench shell responsible for module activation. Future work should generalize renderer registration and persistence behind workspace storage/service adapters.


## Markdown module extraction milestone

`MarkdownModule` now owns its own document lifecycle instead of being embedded directly in the workbench shell:

- Markdown document/open/save/save-as/external-change state;
- hybrid/source/legacy projection state;
- token-authoritative editor integration;
- image assets directory selection and persistence;
- architecture inspector/debug spike surface.

The workbench shell keeps the Markdown module mounted while hidden so editor state survives switching to another module and back. This is an intentional workspace-state policy, though future large modules may need explicit activation/suspension lifecycle hooks.


## Generic renderer registry milestone

`prototype/src/modules/moduleRenderers.tsx` now owns the mapping from module ids to renderer components and lifecycle policy. The workbench shell no longer imports Markdown/Todo components directly or hard-codes module-specific render branches. Renderers can be marked persistent (stay mounted while hidden) or lazy (mount only when active).

Current policies:

- Markdown: persistent, because editor/document state should survive module switching.
- Todo: lazy, because its durable state is already persisted in storage and remounting is cheap.

This is still a static in-code registry, not a dynamic plugin loader. Workspace service injection has now begun; the next boundary is module capability/command contracts and richer native/storage service adapters.


## Workspace service injection seed

`prototype/src/lib/workspaceServices.tsx` now defines the first workspace service boundary. Currently it exposes a synchronous key-value storage service backed by `localStorage`; `TodoModule` consumes storage through this context instead of directly touching browser storage.

This is deliberately small but important: future modules should depend on workspace services rather than platform APIs. The same seam can later provide Electron-backed persistent storage, secure credential storage, filesystem access, terminal processes, remote connections, indexing, and search without rewriting module UI logic.


## Capability/command contract and first command palette

`workspaceModules.ts` now uses typed capabilities and typed module-scoped command IDs instead of unstructured string-only metadata. `validateWorkspaceModuleRegistry` checks duplicate IDs, command namespace ownership, missing capabilities, and renderer coverage for active modules.

`workspaceServices.tsx` now includes a command service. Markdown and Todo register their implemented commands at runtime:

- Markdown: new/open/save/save-as/choose-assets/switch-projection;
- Todo: add/toggle/delete.

The first Cmd/Ctrl+K command palette is implemented in the workbench shell. It currently supports workspace module navigation plus commands exposed by the active module. This is not yet a full command palette: it lacks keyboard selection, fuzzy ranking, command arguments UI, and dynamic plugin-provided commands.


## Workspace storage adapter milestone

The workspace storage contract is now asynchronous and platform-adapted:

- Browser development uses `localStorage` behind the same interface.
- Electron uses main-process IPC and persists key-value data in `userData/workspace-storage.json`.
- Modules consume only `WorkspaceStorage`; they do not know which backend is active.
- Todo waits for asynchronous storage hydration before enabling edits, avoiding load/write races.

This is still simple key-value storage, not a full workspace database. Future work should add schema migrations, per-module namespaces, file-backed workspaces, indexing, and conflict handling.


## Platform filesystem adapter and workspace file service milestone

Markdown file operations are no longer implemented as direct desktop/browser branches inside `MarkdownModule`:

- `prototype/src/lib/platformFileSystem.ts` owns low-level platform handles, Electron desktop bridge access, desktop file/directory handle factories, and browser download fallback helpers.
- `prototype/src/lib/workspaceFileService.ts` exposes high-level workspace file operations: open Markdown, write Markdown, save as, and choose an assets directory.
- `MarkdownModule` consumes `WorkspaceFileService` through workspace services and treats file operations as platform-neutral workflows.

The service currently preserves existing behavior rather than introducing a new permission model: Electron uses native dialog-selected file paths and granted asset directories; Chromium uses File System Access pickers where available; unsupported browser save paths fall back to downloads. Future module migrations should depend on the workspace service instead of importing desktop or browser primitives directly.


## Module lifecycle and service injection contract milestone

Module runtime behavior is now explicit rather than encoded as renderer-local booleans:

- `WorkspaceModuleRuntimeContract` declares `lifecycle` (`persistent`, `lazy`, or `sticky`) and `requiredServices`.
- `prototype/src/modules/moduleRuntimeContracts.ts` is the built-in runtime contract registry. Markdown is persistent and requires `commands` + `files`; Todo is lazy and requires `storage` + `commands`.
- Renderer entries consume those contracts, and the workbench shell activates modules according to lifecycle rather than hard-coded persistence booleans.
- Registry validation now checks that active modules have renderer contracts, command-implementing modules require the command service, and file-capable modules require the file service.

Contract semantics:

- **persistent** modules remain mounted while inactive because in-memory state is expensive or destructive to recreate.
- **lazy** modules mount only while active and should persist durable state through workspace services.
- **sticky** modules lazily mount on first activation, then remain mounted while hidden in their owning pane so process-backed or expensive interactive state survives normal module switching.
- **requiredServices** is a minimal dependency declaration for future permission gating, dependency injection, dynamic plugins, and module isolation.

This is still static built-in registration. It does not yet implement dynamic plugin loading, per-service permission prompts, lifecycle hooks such as suspend/resume, or runtime revocation of services.


## Module-scoped service injection milestone

Workspace services are now scoped before reaching module renderers:

- `WorkspaceModuleServicesProvider` wraps each module instance using its runtime contract.
- Services not declared in `requiredServices` are omitted from that module's context.
- Command registration/execution is namespace-enforced at runtime: a module cannot register or execute commands outside its own `${moduleId}.` namespace through the scoped service.
- Storage is transparently namespaced under `workspace.module.${moduleId}.` while preserving legacy unprefixed reads for existing prototype data.

The workbench shell itself still uses unscoped services because it orchestrates cross-module navigation and the command palette. File services are exposed only when required but are not yet permission-partitioned per module beyond the desktop-shell grant model.


## Workspace shell layout persistence milestone

The workbench shell now persists the active module through the workspace storage service under `workspace.shell.activeModule`. Browser development uses `localStorage`; Electron persists through the main-process workspace storage file. Reloading the app restores the previously active module, and smoke coverage verifies this while also confirming Markdown remains persistent when mounted.

The shell implementation was split so `App` owns service provisioning and `WorkbenchShell` consumes workspace services. This keeps platform state restoration behind the same service boundary rather than direct browser storage access.


## Multi-pane workspace layout milestone

The workbench shell now has an explicit two-pane layout state instead of only a single active module:

- layout modes: single, left/right split, and top/bottom split;
- a focused pane receives module-strip and command-palette activation;
- layout state is validated, normalized, and persisted under `workspace.shell.layout.v1`;
- duplicate lazy modules are swapped rather than mounted twice;
- persistent modules are currently pinned to pane 1 so Markdown editor document/editor state is not destroyed by pane activation or movement;
- closing the secondary pane returns to single-pane mode.

Smoke coverage verifies that split mode shows Markdown and Todo simultaneously, persists across reload, and returns to single mode. Unit coverage validates parsing, duplicate handling, invalid module rejection, and persistent-module pinning.

Current limitation: this is a fixed two-pane model, not a general tiling tree. Persistent modules cannot yet move freely between panes without a more advanced workspace instance/provisioning model.


## Per-module file permission boundary milestone

File-service access is now module-scoped rather than only globally granted by the desktop shell:

- scoped workspace file services inject a `moduleId` context into every file operation;
- Electron main-process file and directory grants are stored per module instead of in one global grant set;
- native open/save/assets dialogs grant only the invoking module;
- desktop file handles carry their owning module context, so later reads/writes cannot silently escape that boundary;
- open-at-launch and open-file documents are granted to the Markdown module because that is the module that consumes them;
- unit coverage verifies that scoped file operations receive the owning module context.

This is an architectural capability boundary, not yet a hard security sandbox. A compromised renderer could still forge a module id because all built-in modules currently share one renderer process. Strong isolation will require per-plugin processes, sandboxed iframes, or a trusted module-host bridge in the dynamic plugin architecture.


## Service adapter framework milestone

`prototype/src/lib/workspaceAdapters.ts` now defines the extension contract for non-editor platform services:

- adapter kinds: terminal, remote, indexing, search;
- metadata: owner module, provided workspace capabilities, required platform services, and lifecycle status;
- registration validation for duplicate kinds, invalid owner modules, owner capability mismatches, and available adapters without factories;
- a registry/factory boundary through which future modules receive adapter instances with module-scoped context.

The initial adapter definitions are intentionally planned rather than implemented. Terminal owns local shell capabilities, Remote owns SSH/remote-file capabilities, and indexing/search are shared workspace services. This creates a stable seam for future feature work without letting modules directly create processes, network connections, or indexes.


## Dynamic module/plugin loading baseline

Built-in modules are now expressed as validated module plugins rather than only hard-coded renderer imports:

- `WorkspaceModulePlugin` bundles module definition, runtime contract, and an asynchronous renderer loader;
- `workspaceModulePluginRegistry` validates plugin id uniqueness, definition/runtime consistency, command namespaces, lifecycle contracts, and service requirements;
- `moduleRenderers` is derived from the plugin registry and uses React lazy loading, so Markdown and Todo are split into asynchronously loaded module chunks;
- renderer activation wraps modules in `Suspense`, providing a concrete loading boundary for future external or heavier plugins.

This is a baseline, not yet third-party plugin support. It does not yet discover plugin files from disk, verify signatures, sandbox untrusted code, support version negotiation, hot reload plugins, or isolate plugin execution in separate processes. Those features should build on this registry contract rather than bypass it.


## Recursive tiling layout milestone

The fixed two-pane workspace layout has been replaced by a validated binary tiling tree:

- leaves own the active module for a pane;
- split nodes recursively arrange children left/right or top/bottom;
- every pane can be split again, non-root panes can be closed, and layout state persists under `workspace.shell.layout.v2`;
- module activation deduplicates lazy modules by swapping rather than mounting duplicates;
- the first leaf remains the persistent-module host and cannot be closed, preserving Markdown editor state while still allowing arbitrary tiling around it;
- `Single` collapses the tree back to the persistent-host leaf.

Unit coverage verifies recursive split/close behavior, invalid-tree rejection, duplicate activation, persistent pinning, and round-trip serialization. Browser smoke verifies split visibility, persistence across reload, and return to single-pane mode.

Remaining layout limitations: pane sizes are equal and not yet user-resizable; drag/drop rearrangement and tabs within panes are not implemented; persistent modules still cannot move freely because that requires a stronger module-instance model.


## Plugin sandbox/host bridge baseline

The security/trust design for external plugins is now documented in `docs/plugin-sandbox-host-bridge.md`. Key decision: external plugin UI should run in a sandboxed iframe or separate web contents and communicate only through a versioned host bridge mediated by a capability gateway. Manifests request capabilities; installation grants them; runtime enforcement checks grants. Built-in modules may remain in the trusted renderer initially, but third-party terminal/network/file plugins must not inherit that trust.


## Integrated modular-workbench product decision

Date: 2026-12-03

The product direction is now explicitly an **integrated modular workbench**, not a plugin-based extensibility platform. Calendar, Todo, Terminal, Remote, and future modules should be first-party built-in modules living in the same repository and release cycle. Module boundaries, lifecycle contracts, scoped services, command namespaces, and adapter contracts remain important because they control coupling and support lazy loading; they are not primarily a defense against untrusted third-party code.

Third-party plugin discovery, external manifests, sandboxed iframes, and plugin signing are deferred. The plugin security primitives currently in `src/lib/plugin*.ts` are reference groundwork only and should not drive the mainline architecture unless a real third-party extension requirement appears.

## Calendar module milestone

Calendar is now a real lazy built-in module rather than a planned placeholder. It supports month navigation, day selection, adding/deleting timed or untimed events, workspace-storage persistence, and `calendar.newEvent` / `calendar.openToday` command registration. It follows the same module contract as Todo and validates the modular-workbench direction without introducing plugin infrastructure.

## Terminal module milestone

Terminal is now a first-party sticky built-in module. The renderer uses xterm.js only for terminal presentation; shell ownership stays in the Electron main process through a narrow IPC service. The main process uses `node-pty` so interactive shells receive a real pseudo-terminal rather than a pipe. `terminal:start`, `terminal:write`, and `terminal:kill` are the only exposed operations, and sessions are cleaned up when their owning renderer is destroyed or the app quits.

Current limitations: terminal session tabs are renderer-owned and do not yet persist across app restarts. New local terminals use the most recently opened or saved Markdown document directory as their working directory, falling back to the user home directory; this is a main-process workspace-context heuristic rather than a full workspace/project model. Sticky terminal state survives normal module switching, but closing the owning pane or collapsing it away in the layout still destroys the renderer-owned session.

## Remote module milestone

Remote is now a first-party sticky built-in module. It manages SSH connection profiles in module-scoped workspace storage and can open an embedded SSH terminal through the same PTY service boundary used by the local Terminal module. SSH launches are structured (`host`, optional `username`, `port`, and `identityFile`) rather than interpolated shell command strings. Passwords are never stored; authentication remains interactive or delegated to the user's SSH agent/keychain.

Current limitations: remote file browsing/SFTP is not implemented; profiles are stored unencrypted and therefore should contain only non-secret connection metadata. Sticky remote shells survive normal module switching, but closing the owning pane or collapsing it away in the layout still destroys the renderer-owned session.


## Sticky module lifecycle milestone

Terminal and Remote now use a third built-in lifecycle policy: `sticky`. A sticky module still lazy-loads and mounts only after first activation, but the workbench remembers its owning pane and keeps the component mounted-but-hidden when the user switches to another module. Activating the same sticky module again targets its owning pane rather than constructing a second instance. This preserves interactive process-backed state such as shell scrollback, working directory, SSH authentication state, and running terminal programs.

This is deliberately a renderer-level lifecycle policy, not a plugin sandbox or multi-instance session manager. It covers normal module switching; explicitly closing the owning pane or collapsing the layout can still remove the component and terminate its session. A future session service should move terminal/remote process ownership further into the workspace shell so sessions can survive pane restructuring and expose multiple named sessions.


## Terminal resize milestone

Terminal and Remote PTYs now synchronize their dimensions with the rendered xterm surface. The renderer uses xterm's fit addon plus a resize observer, then sends normalized row/column dimensions through the scoped terminal service and Electron IPC to `node-pty.resize`. Resize notifications are animation-frame scheduled to avoid resize-observer feedback loops. This covers local shells and structured SSH launches.


## Markdown-aware terminal working-directory milestone

The Electron main process now tracks the directory of the most recently opened or saved Markdown document and uses it as the default working directory for newly started local terminal sessions. This is intentionally small cross-module integration: Markdown does not call into Terminal, and Terminal does not read Markdown state. The desktop shell owns the workspace-context heuristic at the process boundary. Existing terminal sessions keep their original working directory; restarting or creating a session after opening another document picks up the newer context.


## Multiple terminal session milestone

The Terminal module now supports multiple concurrent local shell sessions behind terminal tabs. Each tab owns an independent PTY through the same main-process terminal service; inactive tabs remain mounted-but-hidden inside the sticky Terminal module, so shell scrollback, working directory, and running programs survive both tab switching and workspace module switching. `terminal.start` now means “create a new shell session”, while `terminal.runCommand` targets the active tab. Closing a tab explicitly terminates only that session; closing the final tab restarts a fresh shell.

Current limitations: tabs have generated names rather than user-editable names, session ordering is fixed, and terminal sessions do not persist across application restarts.
