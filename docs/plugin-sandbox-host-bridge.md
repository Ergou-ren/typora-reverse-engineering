# Plugin sandbox and host bridge baseline

> **实现已冻结（2026-12-05）**：本文档描述的是 `prototype/` 中的 Electron 实现，该原型已冻结为行为参考。新应用的技术栈见 [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)。

Date: 2026-12-03
Status: architecture baseline; not implemented as a hard security boundary yet

## Problem

The current built-in modules share one trusted renderer process. That is acceptable for Markdown and Todo, but it is not a safe long-term model for third-party plugins that may access files, terminal processes, credentials, network resources, or remote machines.

The target is an all-in-one workbench, so the plugin boundary must support powerful modules without giving every plugin unrestricted access to the host.

## Trust tiers

1. **builtin** — shipped with the app, reviewed with the app, currently allowed in the main renderer.
2. **trusted local** — installed explicitly by the user, still capable of sensitive operations, but mediated through capability grants.
3. **untrusted** — third-party code that must run in a sandboxed UI context and receive only explicit host APIs.

Trust tier is part of plugin metadata and installation state. It must never be self-declared by plugin JavaScript at runtime.

## Recommended architecture

### UI isolation

External plugin UI should initially run in a sandboxed `iframe` or separate `WebContentsView` with:

- `nodeIntegration: false`;
- `contextIsolation: true`;
- no direct preload access to privileged desktop APIs;
- a strict CSP;
- no access to the main workbench DOM.

An iframe is easier for layout embedding; a separate `WebContentsView` gives stronger process isolation but complicates tiling, focus, drag/drop, and accessibility. The first external-plugin implementation should use a sandboxed iframe because the tiling layout already owns pane frames.

### Host bridge

All plugin communication goes through a versioned message bridge. The bridge is the only way to reach workspace services.

Envelope shape:

```ts
interface PluginHostEnvelope {
  protocolVersion: 1
  pluginId: string
  requestId: string
  direction: 'plugin-to-host' | 'host-to-plugin'
  type: string
  payload?: unknown
}
```

Required properties:

- `pluginId` is assigned by the host, never trusted from the plugin;
- every response uses the originating `requestId`;
- payloads are structured-cloneable JSON-compatible values;
- unknown message types are ignored and logged;
- every service method is capability-checked before execution.

### Capability model

Plugins declare requested capabilities in a manifest. Installation produces an explicit grant record. Runtime enforcement checks the grant, not the manifest alone.

Initial capability families:

- `storage.read` / `storage.write` — namespaced plugin storage only;
- `commands.register` / `commands.execute` — module-scoped command namespace;
- `workspace.layout` — read layout, request focus or pane operations;
- `files.read` / `files.write` — only inside user-granted roots;
- `terminal.spawn` — local process creation, disabled by default;
- `network.connect` — remote/network adapters, disabled by default;
- `credentials.use` — brokered credential handles, never raw secret access by default.

The host should return capability errors as data, not allow exceptions to cross the bridge with host stack traces.

### Service proxying

The existing service architecture already has the right seams:

- `WorkspaceServices` supplies storage/commands/files;
- module runtime contracts declare required services;
- workspace adapters own terminal/remote/indexing/search implementations.

The plugin host bridge should proxy these services rather than inventing a second API:

```text
plugin iframe
  ↔ PluginHostBridge (versioned messages)
    ↔ PluginCapabilityGateway (grant enforcement)
      ↔ scoped WorkspaceServices / WorkspaceAdapters
```

No plugin receives raw `desktopShell`, raw filesystem paths as authorization, or unscoped workspace services.

### Lifecycle

Plugin lifecycle events:

1. discover manifest;
2. validate schema, version, compatibility, permissions;
3. user installs/approves grants;
4. host loads plugin UI in sandbox;
5. plugin registers commands/surfaces through bridge;
6. host may suspend, reload, or terminate plugin;
7. uninstall revokes grants and removes storage according to user choice.

The existing `WorkspaceModulePlugin` contract should remain the public module shape, but external plugins should be loaded through a host adapter that wraps bridge-backed renderers.

## Security invariants

- Manifest declarations are requests, not permissions.
- The host assigns identity; plugins cannot forge another plugin id.
- No raw secrets cross the bridge.
- No raw process handles or file descriptors cross the bridge.
- File access is root-based and module/plugin-scoped.
- Terminal and network capabilities are off by default.
- Every privileged operation is auditable.
- Renderer compromise of an untrusted plugin must not compromise built-in modules.

## Implementation sequencing

1. Add manifest schema and validation for external plugins.
2. Implement bridge envelope validation and unit tests.
3. Add capability gateway in front of scoped services.
4. Build a sandboxed iframe host renderer for one trivial external plugin.
5. Add install/uninstall/grant persistence.
6. Only then consider terminal/network-capable external plugins.

## Explicit non-goals for the first implementation

- no automatic plugin marketplace;
- no hot plugin code updates;
- no arbitrary npm package execution;
- no direct Node.js API inside plugin UI;
- no cross-plugin shared storage;
- no trusted native modules in the first sandbox.

## Implemented security baseline pieces

The first three implementation pieces now exist under `prototype/src/lib/`:

- `pluginManifest.ts` — v1 manifest schema and validation for reverse-domain plugin ids, semantic versions, safe plugin-relative entries, module metadata, and known capability requests.
- `pluginBridge.ts` — protocol-v1 bridge envelope types, validation, host-assigned identity checks, request creation, and response correlation.
- `pluginCapabilities.ts` — grant-based capability gateway primitives for checking/asserting/filtering plugin capabilities.

Unit coverage verifies valid/invalid manifests, unsafe entry rejection, forged plugin identity rejection, unknown message type rejection, request/response correlation, and missing-capability enforcement. These are still library primitives; no external plugin is loaded yet.
