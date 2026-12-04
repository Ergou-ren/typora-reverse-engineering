# Explicit structural intent mode/action design matrix (phase91)

Production behavior was not changed. The lifecycle prototype is shadow-only machine state in the custom probe; it does not alter editing or expose a user-visible structural editing mode.

## Route comparison

| candidate | machine/design row | decision |
|---|---|---|
| `keyboard-one-shot` | `keyboard-one-shot trust=high-explicit-user-action discoverability=low-medium misinvokeRisk=low-medium accessibility=not-sufficient-alone pasteIMEConflict=none lifecycle=one-shot decision=minimum-required` | minimum-required |
| `accessibility-action` | `accessibility-action trust=high-explicit-user-action discoverability=medium misinvokeRisk=low accessibility=required pasteIMEConflict=none lifecycle=one-shot decision=minimum-required` | minimum-required |
| `context-menu` | `context-menu trust=high-explicit-user-action discoverability=high misinvokeRisk=low accessibility=indirect pasteIMEConflict=none lifecycle=one-shot decision=post activation-followup` | post activation-followup |
| `command-palette` | `command-palette trust=high-explicit-user-action discoverability=high misinvokeRisk=low accessibility=indirect pasteIMEConflict=none lifecycle=one-shot decision=post activation-followup` | post activation-followup |
| `programmatic-api` | `programmatic-api trust=test-only discoverability=none misinvokeRisk=not-user-facing accessibility=not-applicable pasteIMEConflict=none lifecycle=one-shot decision=harness-only` | harness-only |
| `persistent-mode` | `persistent-mode trust=medium discoverability=medium misinvokeRisk=high-latent-state accessibility=mode-complex pasteIMEConflict=high lifecycle=modeful decision=rejected-for-minimum-slice` | rejected-for-minimum-slice |

## Shadow-only lifecycle machine evidence

- `armKeyboard=armed entry=keyboard-one-shot status=intent=armed entry=keyboard-one-shot lifecycle=one-shot-selection-lease`
- `selectionChanged=intent=invalidated-selection entry=keyboard-one-shot`
- `editChanged=intent=invalidated-edit entry=accessibility-action canonical=xld**`
- `consume=consumed-one-shot status=intent=consumed entry=context-menu second=consume-rejected intent=consumed entry=context-menu`
- `collapsedArm=arm-rejected=collapsed-selection unknownArm=arm-rejected=unknown-entry`

## Lifecycle decision

Recommended representation is a one-shot selection lease, not a persistent structural editing mode. Arming requires a non-collapsed selection and a known entry point. The lease is valid only for the exact selection and document transaction state observed when armed. It invalidates on selection movement, document mutation, undo/redo, or consumption. Consumption is single-use; repeated consumption fails closed. Collapsed selections and unknown entry points fail closed.

## Activation gate recommendation

Minimum required before activation: keyboard one-shot entry plus an accessibility action, both producing the same explicit structural intent lease. Programmatic API remains harness-only. Context menu and command palette are useful discoverability follow-ups but are not minimum blockers if keyboard and accessibility entries exist. Persistent structural mode is rejected for the minimum slice because latent state creates high misinvocation risk and conflicts with paste/IME expectations.

No paste flavor, IME input, mouse selection, keyboard selection, or programmatic probe metadata may itself imply structural intent.
