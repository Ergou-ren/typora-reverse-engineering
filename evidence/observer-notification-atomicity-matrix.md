# Observer/mediation and notification atomicity matrix (phase145)

Purpose: test controlled-transition-specific observer mediation and notification/post-commit begun-side-effect boundaries around a real begun mutation. Controlled DEBUG harness only; production integration and activation remain no-go.

| check | machine result | verdict |
|---|---|---|
| accessibility read during begun storage mutation | read exposed projected mixed state `> a` before rollback | hard blocker |
| layout/hit/selection during same mutation | no mixed difference detected in this narrow row, but they are not protected by a versioned mediation layer | not sufficient evidence |
| storage callback firing/processing | callback fired synchronously during mutation and directly observed mixed UTF16 length; processing was immediate/unmediated | hard blocker |
| rollback after mutation | exact attributed storage/text/selection rollback succeeded | rollback slice remains valid |
| notification before/around injected failure | injected mid-post simulation emitted `valueChanged` before failure; emitted notification cannot be rolled back | hard blocker |
| normal success notification ordering | controlled success rows post only after complete-after state, but multiple posts are not atomic if failure occurs between them | partial ordering evidence only |

## Verdict

**Hard blocker: controlled transition is not atomic for observers/mediation or notification posting.** Mediated reads can observe mixed state during a real begun mutation, callbacks fire/process immediately rather than version-deferring, and a partial notification cannot be recalled if failure occurs after it is posted. Therefore conditional GO remains suspended and no atomic-transition claim is made.

This does not claim observer suppression or real AT support. It also does not invalidate phase144's narrower synchronous rollback evidence for storage/attribution/selection; it shows that rollback alone is insufficient for atomic externally visible transition semantics.
