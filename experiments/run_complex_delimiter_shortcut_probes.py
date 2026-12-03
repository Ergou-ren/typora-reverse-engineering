import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
def run(name,initial,key):
 p=open_case('complex-delimiter-'+name,initial)
 # select all document body, then trigger shortcut
 body='keystroke "a" using command down\n delay 0.4\n'+key+' delay 0.4\n'+SAVE
 r=activate_body(body,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
cases={
 'nested-strong-em-across':'keystroke "i" using command down\n',
 'strike-leading-tilde':'key code 50 using {control down, shift down}\n',
}
for name,key in cases.items():
 initial='***a*** b ***c***' if name=='nested-strong-em-across' else '~ ~~one~~ and ~~two~~'
 try:out[name]=run(name,initial,key)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/complex-delimiter-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
