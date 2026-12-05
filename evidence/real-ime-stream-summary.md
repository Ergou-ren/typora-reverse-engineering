# Real IME replacement-range stream summary

## pinyin-ni-escape-cancel.log
- events: 4
- replacementRange values: [(9223372036854775807, 0)]
- non-NSNotFound replacementRange observed: False
- committed insertText values: []
- cancellation observed: True

## pinyin-ni-space-commit.log
- events: 4
- replacementRange values: [(9223372036854775807, 0)]
- non-NSNotFound replacementRange observed: False
- committed insertText values: ['"你"']
- cancellation observed: False

## pinyin-nihao-delete-then-commit.log
- events: 7
- replacementRange values: [(9223372036854775807, 0)]
- non-NSNotFound replacementRange observed: False
- committed insertText values: ['"你好"']
- cancellation observed: False

## pinyin-nihao-digit-candidate.log
- events: 7
- replacementRange values: [(9223372036854775807, 0)]
- non-NSNotFound replacementRange observed: False
- committed insertText values: ['"👋"']
- cancellation observed: False

## pinyin-zhongwen-space-commit.log
- events: 10
- replacementRange values: [(9223372036854775807, 0)]
- non-NSNotFound replacementRange observed: False
- committed insertText values: ['"中文"']
- cancellation observed: False

## Conclusion
- Any non-NSNotFound replacementRange observed: False
- Input sources covered: Simplified Chinese Pinyin (`com.apple.inputmethod.SCIM.ITABC`) only; alternate-input-method comparison remains unimplemented in this spike harness.
