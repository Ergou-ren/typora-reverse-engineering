# Fixture-only adapter object model matrix (phase156)

No AppKit objects or real storage/layout are connected. Conditional GO remains suspended.

| object | owner | replace/wrap contract | matrix result |
|---|---|---|---|
| NativeTextStorageAdapter | transaction facade | replace direct storage mutation | owned mutation accepted; unowned direct mutation violation |
| VersionedLayoutReadModel | read facade | replace direct layout/hit reads | owned read accepted; cross-owner direct layout violation |
| AccessibilityMediator | accessibility mediator | replace custom action/read entry | owned action accepted |
| InputCoordinator | input coordinator | replace input/IME entry | owned IME/input accepted |
| CommitNotificationPublisher | notification publisher | replace direct posting | owned publish accepted; cross-owner direct post violation |
| DocumentLifecycleCoordinator | lifecycle coordinator | serialize/block lifecycle | owned save accepted |
| CallbackGate | callback gate | defer processing; firing not suppressed | owned processing accepted |

Unknown/unowned paths are explicit violations, not neutral observations. Implementation-order baseline: fixture contracts -> adapter object skeletons -> cross-object fixture tests -> disposable TextKit fixture -> independent observer-closure audit.
