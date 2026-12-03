import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
def key(ch,mod):return f'keystroke "{ch}" using {mod} down\n delay 0.5\n'
def run(name,initial,body):
 p=open_case('heading-shortcut-'+name,initial);r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
cases={
 'cmd1-plain':('abc',key('1','command')),
 'cmd1-twice':('abc',key('1','command')+key('1','command')),
 'cmd2-plain':('abc',key('2','command')),
 'cmd2-existing-h1':('# abc',key('2','command')),
 'ctrl1-plain':('abc',key('1','control')),
}
out={}
for n,(i,b) in cases.items():
 try:out[n]=run(n,i,b)
 except Exception as e:out[n]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/heading-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
