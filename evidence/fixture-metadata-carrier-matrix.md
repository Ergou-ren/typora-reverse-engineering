# Fixture metadata carrier/encoding matrix (phase188)

Fixture metadata carrier only. No runtime lookup/inquiry, production integration, activation, observer-closure claim, or AT-support claim.

## Machine matrix

| row | evidence | result |
|---|---|---|
| valid encoding | proxy accessibility identifier carries probe marker, hashed run identity, and epoch; validation accepts exact expected metadata | pass |
| leakage prohibition | raw capability, canonical text, direct refs, and object-pointer-like tokens absent from metadata | pass |
| negative paths | forged identity, wrong epoch, raw capability leak, canonical text leak, direct-reference leak, stale teardown, outside-host target, and unknown provenance all reject/violate | pass |

Metadata is encoded as `probe=fixture-accessibility-probe|runHash=<hash>|epoch=<int>`. It exposes no raw run authority or content. Successful identity metadata validation remains candidate evidence only, not runtime target resolution, inquiry routing, AT receipt, or observer closure. Conditional GO remains suspended.
