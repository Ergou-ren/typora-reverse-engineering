import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
def run(kind,n):
 initial={'bracket':'a\\]b','paren':'a\\)b'}[kind];ch={'bracket':']','paren':')'}[kind]
 left=''.join('key code 124\n delay 0.15\n' for _ in range(n))
 p=open_case('autopair-escaped-'+kind+'-right-'+str(n),initial);r=activate_body(left+f'keystroke "{ch}"\n delay 0.5\n'+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for kind in ['bracket','paren']:
 for n in range(4):
  try:out[f'{kind}-left-{n}']=run(kind,n)
  except Exception as e:out[f'{kind}-left-{n}']={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/autopair-escaped-closer-right-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
