import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTE='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n';ENDLINE='key code 124 using command down\ndelay .2\n';RIGHT='key code 124\ndelay .2\n';UNDO='keystroke "z" using command down\ndelay .5\n';TYPEX='keystroke "X"\ndelay .3\n'
def find_end(target):return f'keystroke "f" using command down\ndelay .3\nkeystroke "{target}"\ndelay .5\nkey code 53\ndelay .2\n'+ENDLINE
CLIP='| x | y |\n| - | - |\n| u | v |'
ONE='| aa | bb |\n| - | - |\n| cc | dd |\n'
TWO='| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n'
EMPTY='| aa | bb |\n| - | - |\n| cc |  |\n'
CASES={
 'existing-cell':(ONE,'cc','',PASTE),
 'first-cell-two-rows':(TWO,'cc','',PASTE),
 'empty-cell':(EMPTY,'cc',RIGHT,PASTE),
 'row-overflow-one-row':(ONE,'cc','',PASTE),
 'column-expansion':(ONE,'dd','',PASTE),
 'caret-after-paste':(TWO,'cc','',PASTE+TYPEX),
 'undo-after-paste':(TWO,'cc','',PASTE+UNDO),
}
out={}
for name,(initial,target,extra,action) in CASES.items():
 set_clipboard(CLIP)
 p=open_case('tablegrid-'+name,initial)
 activate_body(find_end(target)+extra+action+SAVE,timeout=14)
 out[name]={'initial':initial,'clipboard':CLIP,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/table-grid-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
