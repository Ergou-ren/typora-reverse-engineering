# Accessibility real action feasibility gate (phase94)

Machine probe evidence:

`actionName=Structural Edit Intent exposed=true api=NSAccessibilityCustomAction invocation=perform-action-object evidenceClass=real-action-object-not-user-gesture invoke={handlerInvoke=true lease=active invocationEvidence=action-handler-direct-not-accessibility-user-path} consume=consume=1 hardGap=no-public-api-to-synthesize-assistive-user-invocation`

Decision: `NSAccessibilityCustomAction` can be exposed on the custom surface and its handler can acquire/consume a real opaque FFI lease. However the probe found no public AppKit API to synthesize the assistive-technology invocation itself; invoking the action handler directly is action-object evidence, not a real accessibility user path or user gesture. Therefore accessibility real-path automation remains a hard evidence blocker.

Evidence classes are distinct: harness-entry-method (phase93), real exposed action object plus direct handler invocation (this phase), and actual assistive-technology/user gesture (not obtained). Existing accessibility text/range probe assertions remain passing. Production editing and visible behavior are unchanged.
