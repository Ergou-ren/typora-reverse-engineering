#!/usr/bin/env python3
import re
from pathlib import Path

root=Path('/Users/devin/repos/typora-reverse-engineering')
out=root/'evidence/real-ime-stream-summary.md'
lines=['# Real IME replacement-range stream summary','']
any_non_notfound=False
for path in sorted((root/'evidence/real-ime-streams').glob('*.log')):
    text=path.read_text()
    events=[]
    for line in text.splitlines():
        if 'state-event=custom-' not in line: continue
        event=line.split('state-event=',1)[1]
        if any(key in event for key in ['set-marked-input','insert-input','commit-range-class','cancel-marked','unmark']):
            events.append(event)
    replacements=[]
    for event in events:
        m=re.search(r'replacement=(\d+),(\d+)',event)
        if m: replacements.append((int(m.group(1)),int(m.group(2))))
    non=[r for r in replacements if r[0] != 9223372036854775807]
    any_non_notfound = any_non_notfound or bool(non)
    commit=re.findall(r'custom-insert value=(.*)',text)
    cancelled='custom-cancel-marked' in text
    lines += [f'## {path.name}',f'- events: {len(events)}',f'- replacementRange values: {sorted(set(replacements))}',f'- non-NSNotFound replacementRange observed: {bool(non)}',f'- committed insertText values: {commit}',f'- cancellation observed: {cancelled}','']
lines += ['## Conclusion',f'- Any non-NSNotFound replacementRange observed: {any_non_notfound}','- Input sources covered: Simplified Chinese Pinyin (`com.apple.inputmethod.SCIM.ITABC`) only; alternate-input-method comparison remains unimplemented in this spike harness.']
out.write_text('\n'.join(lines)+'\n')
print('\n'.join(lines[-4:]))
