import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
def key(ch):return f'keystroke "{ch}" using command down\n delay 0.4\n'
out={}
for n,k,initial in [('cmd3-eq','3','abc\n==='),('cmd4-dash','4','abc\n---')]:
 p=open_case('setext-'+n,initial);r=activate_body(key(k)+SAVE,timeout=20)
 out[n]={'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/setext-shortcut-extra-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
