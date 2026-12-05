import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTEKEY='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n'
def find_end(target):return f'keystroke "f" using command down\ndelay .3\nkeystroke "{target}"\ndelay .5\nkey code 53\ndelay .2\nkey code 124\ndelay .2\n'
SELECT_TO_END='key code 125 using {shift down, command down}\ndelay .3\n'
CLIP='# Paste\n\npara **bold**\n\n- one\n- two'
INIT='---\ntitle: b\n---\n\n- item\n\n```js\ncode\n```\nafter\n'
out={}
for mode,extra in [('caret','keystroke "Z"\ndelay .3\n'),('undo','keystroke "z" using command down\ndelay .5\n')]:
 set_clipboard(CLIP)
 p=open_case('selpaste-yaml-'+mode,INIT)
 activate_body(find_end('b')+SELECT_TO_END+PASTEKEY+extra+SAVE,timeout=15)
 out['yaml-cross-boundary-'+mode]={'initial':INIT,'clipboard':CLIP,'mode':mode,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/yaml-selection-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
