import json,subprocess,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,close_case_windows,set_clipboard
COPY='''key code 125 using command down
 delay 0.2
keystroke "a" using command down
 delay 0.2
tell process "Typora"
click menu item "Copy as HTML Code" of menu 1 of menu bar item "Edit" of menu bar 1
end tell
delay 0.7
'''
EDIT='''key code 51
 delay 0.15
key code 51
 delay 0.15
key code 51
 delay 0.15
keystroke "new"
 delay 0.4
'''
out={}
try:
 close_case_windows();set_clipboard('S');p=open_case('refediting-destination','[x][id]\n\n[id]: /url');r=activate_body(EDIT+COPY,timeout=30);html=subprocess.run(['pbpaste'],capture_output=True,text=True).stdout;src=p.read_text();close_case_windows();out['edit-destination']={'source':src,'html':html} if not r.returncode else {'error':r.stderr.strip()}
except Exception as e:out['edit-destination']={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/reference-link-editing-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
