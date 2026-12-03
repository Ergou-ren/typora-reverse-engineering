import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
BOLD='keystroke "b" using command down\n delay 0.4\n'
def run(name,initial,body):
 p=open_case('strong-underscore-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,(initial,body) in {
 'underscore-strong-toggle':('__abc__','keystroke "a" using command down\n delay 0.4\n'+BOLD),
 'underscore-strong-toggle-twice':('__abc__','keystroke "a" using command down\n delay 0.4\n'+BOLD+BOLD),
}.items():
 try:out[name]=run(name,initial,body)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/strong-underscore-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
