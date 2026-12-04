# Epoch observer/version token matrix (phase109)

Token contract: `model;epoch;rev;render` combines projection model, projection epoch, canonical document revision, and render generation. A single render sequence must share one token. Document edits change revision/render generation but not projection epoch. Rejected cross-model commits change no token. Future atomic commit observers can compare pre/post tokens and suppress reads until the post-commit token is complete.

## Matrix

- `render-sequence tokenCount=1 token=model=1;epoch=0;rev=0;render=663 events=10
`
- `edit-token before=model=1;epoch=0;rev=0;render=663 after=model=1;epoch=0;rev=1;render=664 revisionChanged=true
`
- `rejected-commit commit=-115 tokenUnchanged=true token=model=1;epoch=0;rev=1;render=664
`
- `token-contract model+projectionEpoch+documentRevision+renderGeneration observerUse=compare-token-before-after futureUse=suppress-observers-until-post-commit-token
`

Production behavior is unchanged; tokens are observability metadata only. Remaining gaps: no real observer suppression, no transaction-scoped accessibility notification evidence, no actual cross-model commit.
