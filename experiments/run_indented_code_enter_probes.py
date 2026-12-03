import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
END='key code 125 using command down\n delay 0.3\n'
ENTER='key code 36\n delay 0.7\n'
def typ(t):return ''.join(f'keystroke "{c}"\n delay 0.15\n' for c in t)+'delay 0.6\n'
def run(n,initial,body):
 p=open_case('ic-enter-'+n,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
cases={
 'middle-enter':('    code',END+'key code 123\n delay 0.1\nkey code 123\n delay 0.1\n'+ENTER),
}
out={}
for n,(initial,body) in cases.items():
 try:out[n]=run(n,initial,body)
 except Exception as e:out[n]={'error':repr(e)}
print(json.dumps(out,indent=2))
open('evidence/indented-code-enter-probes.json','w').write(json.dumps(out,indent=2))
