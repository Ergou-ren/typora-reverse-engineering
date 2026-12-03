import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
SAVE='keystroke "s" using command down\n delay 0.5\n'
SELECTALL='key code 125 using command down\n delay 0.2\nkeystroke "a" using command down\n delay 0.2\n'
K='keystroke "k" using command down\n delay 0.5\n'
def run(name,initial,body,clipboard):
 set_clipboard(clipboard)
 p=open_case('link-shortcut-'+name,initial)
 r=activate_body(body+SAVE,timeout=30)
 return {'error':r.stderr.strip()} if r.returncode else {'source':finish_case(p)}
out={}
for name,(initial,body,clipboard) in {
 'selected-url-clipboard':('abc',SELECTALL+K,'https://example.com/x?y=1'),
 'empty-url-clipboard':('',K,'https://example.com/x?y=1'),
 'selected-plain-clipboard':('abc',SELECTALL+K,'plain text'),
 'empty-plain-clipboard':('',K,'plain text'),
}.items():
 try:out[name]=run(name,initial,body,clipboard)
 except Exception as e:out[name]={'error':repr(e)}

# Caret probes type x immediately after the shortcut.
for name,(initial,body,clipboard) in {
 'selected-url-clipboard-type':('abc',SELECTALL+K+'keystroke "x"\n delay 0.4\n','https://example.com/x?y=1'),
 'empty-plain-clipboard-type':('',K+'keystroke "x"\n delay 0.4\n','plain text'),
}.items():
 try:out[name]=run(name,initial,body,clipboard)
 except Exception as e:out[name]={'error':repr(e)}
open('evidence/link-shortcut-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
