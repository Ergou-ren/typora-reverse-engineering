import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'; END='key code 125 using command down\n delay 0.3\n'; SHIFTENTER='key code 36 using shift down\n delay 0.7\n'; ENTER='key code 36\n delay 0.7\n'; BACK='key code 51\n delay 0.5\n'
def typ(t):return ''.join(f'keystroke "{c}"\n delay 0.15\n' for c in t)+'delay 0.6\n'
def run(n,i,b):
 p=open_case('lc-'+n,i);r=activate_body(b+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
cs={
 'shiftenter-empty':('- abc',END+SHIFTENTER),
 'shiftenter-enter':('- abc',END+SHIFTENTER+ENTER),
 'shiftenter-type':('- abc',END+SHIFTENTER+typ('x')),
 'emptycont-backspace':('- abc\n  ',END+BACK),
 'emptycont-enter':('- abc\n  ',END+ENTER),
 'nested-cont-enter':('- parent\n  - child\n  cont',END+ENTER+typ('x')),
}
o={}
for n,(i,b) in cs.items():
 try:o[n]=run(n,i,b)
 except Exception as e:o[n]={'error':repr(e)}
print(json.dumps(o,indent=2))
open('evidence/list-continuation-probes.json','w').write(json.dumps(o,indent=2))
