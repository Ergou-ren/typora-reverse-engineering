import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
CLEAR='key code 42 using command down\n delay 0.5\n'
def run(name,initial,body):
 p=open_case('clear-format-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
cases={
 'mixed-formats':('**bold** and *em*','keystroke "a" using command down\n delay 0.4\n'+CLEAR),
 'underline-code':('<u>under</u> and `code`','keystroke "a" using command down\n delay 0.4\n'+CLEAR),
 'plain':('abc','keystroke "a" using command down\n delay 0.4\n'+CLEAR),
 'link':('[abc](https://example.com)','keystroke "a" using command down\n delay 0.4\n'+CLEAR),
 'math':('$x$','keystroke "a" using command down\n delay 0.4\n'+CLEAR),
 'highlight':('==mark==','keystroke "a" using command down\n delay 0.4\n'+CLEAR),
}
for name,(initial,body) in cases.items():
 try:out[name]=run(name,initial,body)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/clear-format-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
