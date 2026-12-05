# Lookup-only helper accessibility-client matrix (phase190)

Lookup-only helper implementation. No value inquiry, actions, production integration, activation, observer-closure claim, or AT-support claim. Metadata lookup is not treated as runtime value inquiry.

## Machine matrix

| row | evidence | result |
|---|---|---|
| valid lookup | independent helper process uses macOS accessibility client APIs to traverse disposable app hierarchy, reads only probe/runHash/epoch metadata, reports trusted/provenance/error, `inquiryCount=0`, `valueInquiry=not-performed`, `actions=not-performed`; parent consumes capability only after independent pid + metadata corroboration | pass |
| permission states | trusted observed; false maps untrusted-or-denied; missing output maps unknown without changing system settings | pass |
| negative controls | wrong capability/hash/epoch, reused capability, outside-host target, stale teardown, forged identity, unknown provenance, and attempted value/action absence all fail closed or remain absent | pass |

## Boundary

This is the first real helper-triggered **target lookup** evidence. It is not value inquiry execution, inquiry routing proof, AT receipt, observer closure, production readiness, activation readiness, or atomic behavior evidence. Controlled runtime inquiry remains no-go until separate inquiry prerequisites are satisfied. Conditional GO remains suspended.
