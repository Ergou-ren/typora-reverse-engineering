import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTE='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n';ENDCELL='key code 124 using command down\ndelay .2\n'
def find_end(target):return f'keystroke "f" using command down\ndelay .3\nkeystroke "{target}"\ndelay .5\nkey code 53\ndelay .2\n'+ENDCELL
INIT='| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n'
CASES={
 'no-leading-or-trailing-pipes':'x | y\n- | -\nu | v',
 'leading-no-trailing-pipes':'| x | y\n| - | -\n| u | v',
 'no-leading-with-trailing-pipes':'x | y |\n- | - |\nu | v |',
 'mismatched-separator-columns':'| x | y |\n| - |\n| u | v |',
 'equals-separator':'| x | y |\n| == | == |\n| u | v |',
 'inconsistent-columns':'| x | y | z |\n| - | - |\n| u | v |',
 'header-and-separator-only':'| x | y |\n| - | - |',
 'table-then-paragraph':'| x | y |\n| - | - |\n| u | v |\n\nafter para',
 'paragraph-before-table':'intro\n\n| x | y |\n| - | - |\n| u | v |',
}
out={}
for name,clip in CASES.items():
 set_clipboard(clip)
 p=open_case('noncanon-table-'+name,INIT)
 activate_body(find_end('cc')+PASTE+SAVE,timeout=14)
 out[name]={'initial':INIT,'clipboard':clip,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/noncanonical-table-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
