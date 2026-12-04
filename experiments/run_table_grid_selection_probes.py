import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTE='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n'
def find_selected(target):return f'keystroke "f" using command down\ndelay .3\nkeystroke "{target}"\ndelay .5\nkey code 53\ndelay .2\n'
CLIP='| x | y |\n| - | - |\n| u | v |'
TWO='| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n'
WIDE='| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |\n| ff | gg | hh |\n'
CASES={
 'first-cell-selection':(TWO,'cc'),
 'second-row-first-cell-selection':(TWO,'ee'),
 'wide-second-row-second-cell-selection':(WIDE,'gg'),
}
out={}
for name,(initial,target) in CASES.items():
 set_clipboard(CLIP)
 p=open_case('tableselect-'+name,initial)
 activate_body(find_selected(target)+PASTE+SAVE,timeout=14)
 out[name]={'initial':initial,'clipboard':CLIP,'selectedText':target,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/table-grid-selection-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
