import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTE='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n'
def find_end(t):return f'keystroke "f" using command down\ndelay .3\nkeystroke "{t}"\ndelay .5\nkey code 53\ndelay .2\nkey code 124\ndelay .2\n'
SELEND='key code 125 using {shift down, command down}\ndelay .3\n'
out={}
def run(name,initial,target,clip,extra=''):
 set_clipboard(clip); p=open_case('p4-'+name,initial)
 activate_body(find_end(target)+extra+PASTE+SAVE,timeout=15)
 out[name]={'initial':initial,'clipboard':clip,'source':finish_case(p)}
run('math-leading-space','$$\nabc\n$$\n','abc','x\n  $$\ny')
run('math-trailing-space','$$\nabc\n$$\n','abc','x\n$$  \ny')
run('fence-math-shaped','```\n$$\nabc\n$$\n```\n','abc','x\n$$\ny')
run('html-math-shaped','<pre>\n$$\nabc\n$$\n</pre>\n','abc','x\n$$\ny')
# escaped pipe in pasted table, caret end cc in wide existing table
INIT='| aa | bb | zz |\n| - | - | - |\n| cc | dd | ee |\n'
run('escaped-pipe-table',INIT,'cc','| a \\| b | y |\n| - | - |\n| u | v |')
# raw-start selections crossing out of containers
CLIP='# Paste\n\npara **bold**\n\n- one\n- two'
for cname,initial,target in [
 ('fence-start','```js\nabc\n```\nafter\n','abc'),
 ('math-start','$$\nabc\n$$\nafter\n','abc'),
 ('yaml-start','---\ntitle: abc\n---\nafter\n','abc')]:
 for mode,extra in [('caret','keystroke "Z"\ndelay .3\n'),('undo','keystroke "z" using command down\ndelay .5\n')]:
  set_clipboard(CLIP); p=open_case('p4-'+cname+'-'+mode,initial)
  activate_body(find_end(target)+SELEND+PASTE+extra+SAVE,timeout=15)
  out[cname+'-'+mode]={'initial':initial,'clipboard':CLIP,'mode':mode,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/phase4-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
