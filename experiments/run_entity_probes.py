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
delay 0.8
'''
cases={'amp':'A &amp; B','copy':'A &copy; B','numeric':'A &#169; &#x1F600; B','invalid':'A &notanentity; B','escaped':'A \\&amp; B','code':'`A &amp; B`'}
out={}
for name,initial in cases.items():
 try:
  close_case_windows();set_clipboard('SENTINEL');p=open_case('entity-'+name,initial);r=activate_body(COPY,timeout=20)
  html=subprocess.run(['pbpaste'],capture_output=True,text=True).stdout;close_case_windows()
  out[name]={'source':p.read_text(),'html':html} if not r.returncode else {'error':r.stderr.strip()}
 except Exception as e:out[name]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/entity-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
print(json.dumps(out,indent=2,ensure_ascii=False))
