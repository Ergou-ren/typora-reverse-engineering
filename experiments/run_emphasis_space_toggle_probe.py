import sys,json
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case
p=open_case('emphasis-space-toggle','pre *abc* post')
body='''key code 123 using command down
 delay 0.2
 repeat 3 times
  key code 124
 end repeat
 repeat 5 times
  key code 124 using shift down
 end repeat
 delay 0.2
 keystroke "i" using command down
 delay 0.4
 keystroke "s" using command down
 delay 0.5
'''
r=activate_body(body,timeout=30)
out={'source':finish_case(p)} if not r.returncode else {'error':r.stderr.strip()}
open('evidence/emphasis-space-toggle-probe.json','w').write(json.dumps(out,indent=2))
print(json.dumps(out,indent=2))
