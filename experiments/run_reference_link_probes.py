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
def clipboard_html():return subprocess.run(['pbpaste'],capture_output=True,text=True).stdout
def run_copy(name,initial,body=''):
 close_case_windows();set_clipboard('S');p=open_case('reflink-'+name,initial);r=activate_body(body+COPY,timeout=30);html=clipboard_html();close_case_windows()
 return {'source':p.read_text(),'html':html} if not r.returncode else {'error':r.stderr.strip()}
def type_text(text):
 out=[]
 for ch in text:
  if ch==' ':out.append('key code 49\n delay 0.1\n')
  elif ch=='\n':out.append('key code 36\n delay 0.2\n')
  else:out.append(f'keystroke "{ch}"\n delay 0.1\n')
 return ''.join(out)
move_start='key code 126 using command down\n delay 0.2\nkey code 124 using command down\n delay 0.2\n'
out={}
cases={
 'full-title':'[x][id]\n\n[id]: https://example.com "Title"',
 'collapsed':'[y][]\n\n[y]: /y.png',
 'shortcut':'[z]\n\n[z]: /z',
 'case-space':'[label][Docs   Guide]\n\n[docs guide]: /docs',
 'unresolved':'[x][missing]\n\n[id]: /url',
 'image':'![alt][img]\n\n[img]: /i.png "IT"',
 'angle-single':"[x][id]\n\n[id]: <https://example.com/a b> 'T'",
 'paren-title':'[x][id]\n\n[id]: /url (T)',
}
for n,i in cases.items():
 try:out[n]=run_copy(n,i)
 except Exception as e:out[n]={'error':repr(e)}
for n,text in [('typed-full','[x][id]'),('typed-collapsed','[id][]'),('typed-shortcut','[id]')]:
 initial='seed\n\n[id]: /url "T"'
 try:out[n]=run_copy(n,initial,move_start+type_text(' '+text))
 except Exception as e:out[n]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/reference-link-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
print(json.dumps(out,indent=2,ensure_ascii=False))
