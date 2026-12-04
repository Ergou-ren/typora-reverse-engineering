# Locked executable positive helper matrix (phase209)

Executable positive branch now exists in `approvedCommit` implementation, controlled by approval token binding `hash(commit|runbookHash|one-value-one-target-one-run)`. Missing approval, missing/wrong commit binding, wrong runbook hash, expired approval, and wrong approval token hard-fail before lookup/inquiry. Valid approval shape is tested only with `--dry-run=true`, yielding eligible output with `inquiryCount=0` and `valueAttributeRequests=0`; no test executes a value request.

Binding model: `approvedCommit` is the implementation commit containing executable branch and related harness files. Later docs/evidence commits do not invalidate approval if machine comparison `git diff approvedCommit..HEAD -- platform/macos-spike/Sources/macos-spike/main.swift platform/macos-spike/Sources/macos-spike/NativeTransitionFacade.swift platform/macos-spike/Sources/macos-spike/App.swift` is empty; the execution artifact must record both HEAD and this diff result. Any implementation-file difference hard-fails.

Positive inquiry remains unexecuted and no-go pending new reviewer decision. Conditional GO remains suspended.
