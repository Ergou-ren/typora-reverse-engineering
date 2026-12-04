import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
INIT='| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n'
CLIP='# Paste\n\npara **bold**\n\n- one\n- two'
find='keystroke "f" using command down\ndelay .3\nkeystroke "cc"\ndelay .5\nkey code 53\ndelay .2\nkey code 124\ndelay .2\nrepeat 2 times\nkey code 124 using shift down\ndelay .15\nend repeat\n'
out={}
for mode,extra in [('caret','keystroke "Z"\ndelay .3\n'),('undo','keystroke "z" using command down\ndelay .5\n')]:
 set_clipboard(CLIP)
 p=open_case('crosscell-'+mode,INIT)
 activate_body(find+'keystroke "v" using command down\ndelay .8\n'+extra+'keystroke "s" using command down\ndelay .5\n',timeout=14)
 out['cross-table-cell-'+mode]={'initial':INIT,'clipboard':CLIP,'mode':mode,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/cross-table-cell-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
