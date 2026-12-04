# Structural entry acquisition wiring matrix (phase93)

Shadow-only probe evidence. Keyboard entry is a real keyDown event path inside the custom surface probe (command-option-S); accessibility uses the harness entry method that a future OS accessibility action would call. The accessibility row is not evidence of a real OS user gesture; real accessibility automation remains an evidence gap.

- `entry-keyboard presence=lease=active consume=consume=1 repeat=consume=-111 envelope={envelope content=4..9 open=2..4 close=9..11 caret=4 expanded=1} visualLen=11 visual=> **a\n> b**`
- `entry-accessibility arm=acquired entry=accessibility-action visualUTF8=4..9 visualLen=11 consume=consume=1 repeat=consume=-111 automationEvidence=harness-entry-method-not-os-user-gesture`
- `entry-selection-moved consume=consume-rejected=selection-moved-no-ffi-consume`
- `entry-collapsed presence=lease=none`
- `entry-ordinary-mouse presence=lease=none canonical=> **a`
- `entry-ordinary-keyboard-movement presence=lease=none canonical=> **a`
- `entry-ordinary-paste presence=lease=none canonical=> **x**`
- `entry-ordinary-ime presence=lease=none canonical=hello啊`

Decision: explicit entry paths acquire opaque FFI leases and consume to structural planner exactly once. Mouse selection, keyboard movement, paste, and IME input never acquire leases implicitly. Production paste/IME behavior remains unchanged. Full structural activation remains blocked by real OS accessibility automation evidence, rendering parity, and lack of production input transaction wiring.
