import json,sys,subprocess
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard,run_osa

CLIP='# Paste\n\npara **bold**\n\n- one\n- two'
INIT='$$\nabc\n$$\nafter\n'
p=open_case('mathstart-final',INIT)
activate_body('delay 0.35')
activate_body('key code 126')
activate_body('delay 0.15')
activate_body('key code 125 using {shift down, command down}')
activate_body('delay 0.2')
set_clipboard(CLIP)
activate_body('keystroke "v" using command down')
activate_body('delay 0.25')
activate_body('keystroke "z"')
activate_body('delay 0.2')
try:
 run_osa('tell application "Typora" to activate\ndelay 0.15\ntell application "System Events"\nkeystroke "s" using command down\nend tell',timeout=30)
except Exception as error:
 print(f'save warning: {error}',file=sys.stderr)
output=finish_case(p)
result={'math-start-up-arrow-selection':{'initial':INIT,'clipboard':CLIP,'output':output,'note':'Caret moved one visual line up from document end into rendered math, then Shift+Cmd+Down selected through document end.'}}
print(json.dumps(result,ensure_ascii=False,indent=2))
