import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
START='key code 123 using command down\n delay 0.2\n'
RIGHT4=''.join('key code 124 using shift down\n delay 0.1\n' for _ in range(4))
B='keystroke "b" using command down\n delay 0.5\n'
SELECTALL='key code 125 using command down\n delay 0.2\nkeystroke "a" using command down\n delay 0.2\n'
def run(name,initial,body):
 p=open_case('strong-edge-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,(initial,body) in {
 'trailing-space':('abc def',START+RIGHT4+B),
 'underscore':('__abc__',SELECTALL+B),
 'wrap-twice':('abc',SELECTALL+B+B),
}.items():
 try:out[name]=run(name,initial,body)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/strong-edge-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
