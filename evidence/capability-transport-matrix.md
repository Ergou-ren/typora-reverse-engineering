# Capability exchange transport fixture matrix (phase186)

Transport fixture only. No runtime target lookup/inquiry, production integration, activation, observer-closure claim, or AT-support claim.

## Transport choice

Chosen transport: **parent→helper launch arguments**. Rationale: simplest deterministic one-shot delivery to a child helper process, requires no shared filesystem cleanup, no inherited environment mutation, and fits the existing helper-process skeleton. The capability is opaque text, not an object reference.

## Risk audit

| risk | mitigation / residual |
|---|---|
| leakage through process argument visibility | accepted only for disposable fixture; single-use limits replay but pre-first-use theft can cause denial/forged consumption, so production use remains blocked |
| forgery | wrong/forged token fails registry validation |
| replay | single-use consumption rejects reuse |
| teardown resurrection | teardown marks token stale and validation fails |
| helper bypass | helper receives no object references and reports targetLookup none/inquiryCount zero in dry run |
| provenance confusion | unknown provenance remains hard-fail |

## Machine matrix

| row | evidence | result |
|---|---|---|
| valid transport | encoded launch argument reaches independent helper, decodes exactly, consumes validly once, inquiryCount zero | pass |
| negative paths | corrupt transport rejected; wrong/forged capability, wrong epoch, stale teardown, reuse, unknown provenance all hard fail/violation | pass |

Transport success does not prove runtime target resolution, inquiry routing, AT receipt, observer closure, or production readiness. Conditional GO remains suspended.
