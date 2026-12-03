import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'; START='key code 123 using command down\n delay 0.3\n'
def run(name,initial,ch):
 p=open_case('autopair-punct-'+name,initial);r=activate_body(START+f'keystroke "{ch}"\n delay 0.5\n'+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for punct in '.;:!?':
 for name,ch in [('bracket','['),('paren','(')]:
  key=f'{name}-before-{"semicolon" if punct==";" else "colon" if punct==":" else "exclamation" if punct=="!" else "question" if punct=="?" else "period"}'
  try:out[key]=run(key,punct+'abc',ch)
  except Exception as e:out[key]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/autopair-punctuation-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
