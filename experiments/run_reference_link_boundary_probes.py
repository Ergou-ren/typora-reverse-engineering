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
def run(n,i):
 close_case_windows();set_clipboard('S');p=open_case('refboundary-'+n,i);r=activate_body(COPY,timeout=25);html=subprocess.run(['pbpaste'],capture_output=True,text=True).stdout;close_case_windows()
 return {'source':p.read_text(),'html':html} if not r.returncode else {'error':r.stderr.strip()}
cases={
 'image-external':'![alt][img]\n\n[img]: https://example.com/i.png "IT"',
 'image-shortcut':'![img]\n\n[img]: https://example.com/i.png',
 'angle-no-space':'[x][id]\n\n[id]: <https://example.com/a> "T"',
 'angle-image':'![x][id]\n\n[id]: <https://example.com/a.png> "T"',
 'multiline-title':'[x][id]\n\n[id]: /url\n  "T"',
}
out={}
for n,i in cases.items():
 try:out[n]=run(n,i)
 except Exception as e:out[n]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/reference-link-boundary-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
