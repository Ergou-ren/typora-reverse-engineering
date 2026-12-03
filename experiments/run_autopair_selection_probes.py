import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'; SEL='keystroke "a" using command down\n delay 0.3\n'
def run(name,ch,after=''):
 p=open_case('autopair-selection-'+name,'abc');r=activate_body(SEL+f'keystroke "{ch}"\n delay 0.4\n'+after+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,ch in [('bracket','['),('paren','(')]:
 for suffix,after in [('wrap',''),('wrap-type-x','keystroke "x"\n delay 0.4\n')]:
  try:out[name+'-'+suffix]=run(name+'-'+suffix,ch,after)
  except Exception as e:out[name+'-'+suffix]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/autopair-selection-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
