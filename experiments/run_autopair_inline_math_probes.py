import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
def run(n):
 left=''.join('key code 123\n delay 0.15\n' for _ in range(n))
 p=open_case('autopair-inline-math-'+str(n),'$abc$');r=activate_body(left+'keystroke "["\n delay 0.5\n'+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for n in range(5):
 try:out[f'left-{n}']=run(n)
 except Exception as e:out[f'left-{n}']={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/autopair-inline-math-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
