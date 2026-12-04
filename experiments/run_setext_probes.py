import json,subprocess,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,close_case_windows,set_clipboard,finish_case
COPY='''key code 125 using command down
 delay 0.2
keystroke "a" using command down
 delay 0.2
tell process "Typora"
click menu item "Copy as HTML Code" of menu 1 of menu bar item "Edit" of menu bar 1
end tell
delay 0.7
'''
SAVE='keystroke "s" using command down\n delay 0.5\n'
def clipboard_html():return subprocess.run(['pbpaste'],capture_output=True,text=True).stdout
def type_text(text):
 parts=[]
 for ch in text:
  if ch=='\n':parts.append('key code 36\n delay 0.25\n')
  elif ch==' ':parts.append('key code 49\n delay 0.12\n')
  elif ch=='=':parts.append('keystroke "="\n delay 0.12\n')
  elif ch=='-':parts.append('keystroke "-"\n delay 0.12\n')
  else:parts.append(f'keystroke "{ch}"\n delay 0.12\n')
 return ''.join(parts)
def key(ch,mod):return f'keystroke "{ch}" using {mod} down\n delay 0.4\n'
def run_copy(name,initial,body=''):
 close_case_windows();set_clipboard('SENTINEL');p=open_case('setext-'+name,initial);r=activate_body(body+COPY,timeout=35);html=clipboard_html();close_case_windows()
 return {'source':p.read_text(),'html':html} if not r.returncode else {'error':r.stderr.strip()}
def run_save(name,initial,body):
 close_case_windows();p=open_case('setext-'+name,initial);r=activate_body(body+SAVE,timeout=35)
 return {'source':finish_case(p)} if not r.returncode else {'error':r.stderr.strip()}
out={}
for n,i in [('paste-eq','abc\n==='),('paste-dash','abc\n---'),('blank-dash','abc\n\n---'),('multiline-eq','abc\ndef\n==='),('atx-then-dash','# abc\n---')]:
 try:out[n]=run_copy(n,i)
 except Exception as e:out[n]={'error':repr(e)}
for n,text in [('typed-eq','abc\n==='),('typed-dash','abc\n---')]:
 try:out[n]=run_copy(n,'',type_text(text))
 except Exception as e:out[n]={'error':repr(e)}
for n,keys in [('cmd1-eq',key('1','command')),('cmd2-eq',key('2','command')),('cmd1-dash',key('1','command'))]:
 initial='abc\n===' if n!='cmd1-dash' else 'abc\n---'
 try:out[n]=run_save(n,initial,keys)
 except Exception as e:out[n]={'error':repr(e)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/setext-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
print(json.dumps(out,indent=2,ensure_ascii=False))
