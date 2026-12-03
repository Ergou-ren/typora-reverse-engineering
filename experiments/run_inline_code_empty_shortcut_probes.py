import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
CODE='keystroke "`" using control down\n delay 0.5\n'
def run(name,body):
 p=open_case('inline-code-empty-'+name,'')
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,body in {'empty':CODE,'empty-type-x':CODE+'keystroke "x"\n delay 0.4\n'}.items():
 try:out[name]=run(name,body)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/inline-code-empty-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
