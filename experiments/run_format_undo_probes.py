import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
SELECTALL='key code 125 using command down\n delay 0.2\nkeystroke "a" using command down\n delay 0.2\n'
B='keystroke "b" using command down\n delay 0.4\n'
Z='keystroke "z" using command down\n delay 0.5\n'
def run(name,body):
 p=open_case('format-undo-'+name,'abc')
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,body in {
 'bold-undo':SELECTALL+B+Z,
 'bold-undo-redo':SELECTALL+B+Z+'keystroke "z" using {command down, shift down}\n delay 0.5\n',
}.items():
 try:out[name]=run(name,body)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/format-undo-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
