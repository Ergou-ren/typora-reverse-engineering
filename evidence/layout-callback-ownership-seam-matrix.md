# Layout callback ownership seam matrix (phase168)

Minimal disposable fixture design/audit only. It uses real disposable TextKit callback surfaces but does not claim production control, observer closure, or full layout ownership.

## Ownership model

- **Callback firing** is platform-owned. The fixture may observe callbacks but cannot guarantee that AppKit will not fire them or perform internal layout work.
- **Callback processing** is transaction-facade-owned in the fixture model. During an active transition, explicit processing fail-closes and remains deferred. After commit, the transaction facade drains pending callback work. Abort discards pending callback work.
- **Unowned processing** is a violation and must not mutate owned state.

## Machine matrix

| row | machine evidence | result |
|---|---|---|
| success | active complete-layout callback fired once; active processing returned `fail-closed-deferred` and recorded violation; after commit transaction facade processed one pending event | pass |
| abort | callback firing occurred; pending callback work was discarded and owned processed count stayed zero | pass |
| unowned processing | unowned processing returned violation, recorded `unownedProcessing`, and processed zero events | pass |
| asynchronous timing | platform callback scheduling/internal layout processing are not owned or controllable | hard blocker |

## Verdict

The fixture can model firing-vs-processing ownership and fail-closed deferral, but **asynchronous layout timing and AppKit-internal layout processing are not controllable from this seam**. This remains a hard blocker for production integration/activation and for any claim of observer closure or atomic platform layout behavior. Controlled fixture evidence is not real AT/runtime receipt evidence.
