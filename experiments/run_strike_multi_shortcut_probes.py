import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
STRIKE='keystroke "`" using {control down, shift down}\n delay 0.5\n'
def run(name,initial,body):
 p=open_case('strike-multi-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
body='keystroke "a" using command down\n delay 0.4\n'+STRIKE
try:out['select-all-separate-strikes']=run('select-all','~~one~~ and ~~two~~',body)
except Exception as e:out['select-all-separate-strikes']={'error':repr(e)}
open('evidence/strike-multi-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
