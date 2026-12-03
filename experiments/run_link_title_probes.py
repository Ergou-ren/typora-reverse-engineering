import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
TOUCH='key code 124\n delay 0.2\n keystroke "x"\n delay 0.2\n key code 51\n delay 0.3\n'
def run(name,initial):
 p=open_case('link-title-'+name,initial)
 r=activate_body(TOUCH+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,initial in {
 'double-title':'[abc](https://example.com "title")',
 'single-title':"[abc](https://example.com 'title')",
 'paren-title':'[abc](https://example.com (title))',
 'no-title':'[abc](https://example.com)',
}.items():
 try:out[name]=run(name,initial)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/link-title-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
print(json.dumps(out,indent=2,ensure_ascii=False))
