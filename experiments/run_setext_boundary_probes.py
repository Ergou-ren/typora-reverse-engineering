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
cases={
 'indent2':'abc\n  ===','trailspace':'abc\n===  ','single-dash':'abc\n-','indent4':'abc\n    ===',
 'eq1':'abc\n=','eq2':'abc\n==','dash2':'abc\n--','dash3':'abc\n---',
}
out={}
for n,i in cases.items():
 close_case_windows();set_clipboard('S');p=open_case('setext-boundary-'+n,i);r=activate_body(COPY,timeout=20)
 html=subprocess.run(['pbpaste'],capture_output=True,text=True).stdout;close_case_windows()
 out[n]={'source':p.read_text(),'html':html} if not r.returncode else {'error':r.stderr.strip()}
open('/Users/devin/repos/typora-reverse-engineering/evidence/setext-boundary-probes.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
