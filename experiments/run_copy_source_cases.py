import sys,time,subprocess
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,close_case_windows
from pathlib import Path

def copy_source(name,source_path):
 data=Path(source_path).read_text()
 p=open_case(name,data)
 activate_body('''
 keystroke "/" using command down
 delay 0.7
 keystroke "a" using command down
 delay 0.2
 keystroke "c" using command down
 delay 0.3
''',timeout=12)
 time.sleep(.4)
 copied=subprocess.check_output(['pbpaste']).decode('utf-8','replace')
 close_case_windows()
 print(name,'equal',copied==data,'len',len(copied),len(data),'newline',copied.count('\n'),data.count('\n'))
 if copied!=data:
  for i,(a,b) in enumerate(zip(copied,data)):
   if a!=b:
    print(' firstdiff',i,repr(a),repr(b)); break
  print(' copied_end',repr(copied[-80:]),'data_end',repr(data[-80:]))
for name,path in [
 ('copy-valid','/Users/devin/repos/typora-ui-demo/mode-sync-valid.md'),
 ('copy-malformed','/Users/devin/repos/typora-ui-demo/mode-sync-malformed.md'),
 ('copy-inline','/Users/devin/repos/typora-ui-demo/mode-sync-inline.md')]:
 try: copy_source(name,path)
 except Exception as e: print(name,'ERROR',e)
