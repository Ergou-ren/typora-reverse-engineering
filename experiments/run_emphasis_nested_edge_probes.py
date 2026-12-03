import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
SAVE='keystroke "s" using command down\n delay 0.5\n'
I='keystroke "i" using command down\n delay 0.4\n'
SELECTALL='key code 125 using command down\n delay 0.2\nkeystroke "a" using command down\n delay 0.2\n'
def select_literal(target):
 return f'''
tell application "System Events"
 keystroke "f" using command down
 delay 0.2
 keystroke "{target}"
 delay 0.2
 key code 53
 delay 0.2
end tell
'''
# Keyboard-driven exact selection is brittle; use select-all for whole-core cases and word selection for intraword probe.
def run(name,initial,body):
 p=open_case('emph-edge-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,(initial,body) in {
 'strong-core-twice':('**abc**',SELECTALL+I+I),
 'underscore-strong-core':('__abc__',SELECTALL+I),
 'literal-intraword':('foo_bar_baz',SELECTALL+I),
}.items():
 try:out[name]=run(name,initial,body)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/emphasis-nested-edge-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
