import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
SELECT='key code 125 using command down\n delay 0.2\nkeystroke "a" using command down\n delay 0.2\n'
ITALIC='keystroke "i" using command down\n delay 0.6\n'
def run(name,initial,body):
 p=open_case('em-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,(initial,body) in {
 'wrap':('abc',SELECT+ITALIC),
 'unwrap':('*abc*',SELECT+ITALIC),
 'wrap-twice':('abc',SELECT+ITALIC+ITALIC),
 'empty':('',ITALIC),
}.items():
 try:out[name]=run(name,initial,body)
 except Exception as e:out[name]={'error':repr(e)}
print(json.dumps(out,indent=2))
open('evidence/emphasis-shortcut-probes.json','w').write(json.dumps(out,indent=2))
