import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTEKEY='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n'
def find(target):return f'keystroke "f" using command down\ndelay .3\nkeystroke "{target}"\ndelay .5\nkey code 53\ndelay .2\n'
def find_end(target):return find(target)+'key code 124\ndelay .2\n'
SELECT_TO_END='key code 125 using {shift down, command down}\ndelay .3\n'
SELECT_ALL='keystroke "a" using command down\ndelay .3\n'
CLIP='# Paste\n\npara **bold**\n\n- one\n- two'
DOC='abc\n\ndef\n\nghi\n'
RAW='- item\n\n> quote\n\n```js\ncode\n```\n\n$$\nx\n$$\n\n---\na: b\n---\nafter\n'
TABLE='before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter\n'
CASES={
 'inline-selection':('abc def ghi',find('abc')),
 'cross-paragraph-selection':(DOC,find_end('abc')+SELECT_TO_END),
 'cross-raw-boundary-selection':(RAW,find_end('item')+SELECT_TO_END),
 'table-cell-selection':(TABLE,find('cc')),
 'cross-table-boundary-selection':(TABLE,find_end('cc')+SELECT_TO_END),
 'whole-document-selection':(DOC,SELECT_ALL),
}
out={}
for name,(initial,select) in CASES.items():
 for mode,extra in [('caret','keystroke "Z"\ndelay .3\n'),('undo','keystroke "z" using command down\ndelay .5\n')]:
  set_clipboard(CLIP)
  p=open_case('selpaste-'+name+'-'+mode,initial)
  activate_body(select+PASTEKEY+extra+SAVE,timeout=15)
  out[name+'-'+mode]={'initial':initial,'clipboard':CLIP,'selectionAction':name,'mode':mode,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/complex-selection-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
