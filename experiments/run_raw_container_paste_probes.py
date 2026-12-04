import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
PASTE='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n';ENDLINE='key code 124 using command down\ndelay .2\n'
def find_end(target):
 return f'keystroke "f" using command down\ndelay .3\nkeystroke "{target}"\ndelay .5\nkey code 53\ndelay .2\n'+ENDLINE
CASES={
 'quoted-fence':('> ```js\n> abc\n> ```\n','abc','x\n```\ny'),
 'nested-list-fence':('- item\n\n  ```js\n  abc\n  ```\n','abc','x\n```\ny'),
 'math':('$$\nabc\n$$\n','abc','x\n$$\ny'),
 'yaml-dash':('---\ntitle: value\n---\nbody\n','value','x\n---\ny'),
 'yaml-dot':('---\ntitle: value\n...\nbody\n','value','x\n...\ny'),
}
out={}
for name,(initial,target,clip) in CASES.items():
 set_clipboard(clip)
 p=open_case('rawpaste-'+name,initial)
 activate_body(find_end(target)+PASTE+SAVE,timeout=14)
 out[name]={'initial':initial,'clipboard':clip,'source':finish_case(p)}
print(json.dumps(out,indent=2,ensure_ascii=False))
open('/Users/devin/repos/typora-reverse-engineering/evidence/raw-container-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
