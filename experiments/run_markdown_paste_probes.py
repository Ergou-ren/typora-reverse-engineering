import json,subprocess,sys,time
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,close_case_windows,set_clipboard,finish_case
PASTE='key code 125 using command down\ndelay .2\nkeystroke "v" using command down\ndelay 1.0\n'
SAVE='keystroke "s" using command down\ndelay .6\n'
COPYHTML='key code 125 using command down\ndelay .15\nkeystroke "a" using command down\ndelay .15\ntell process "Typora"\nclick menu item "Copy as HTML Code" of menu 1 of menu bar item "Edit" of menu bar 1\nend tell\ndelay .5\n'
MD='# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n| a | b |\n| - | - |\n| c | d |\n\n```js\ncode\n```\n'
CASES={
 'empty':('',PASTE),
 'paragraph-end':('abc',PASTE),
 'list-end':('- item',PASTE),
 'quote-end':('> item',PASTE),
 'table-end':('| a | b |\n| - | - |\n| c | d |',PASTE),
}
out={}
for name,(initial,action) in CASES.items():
 set_clipboard(MD)
 p=open_case('paste-'+name,initial)
 activate_body(action+SAVE,timeout=15)
 source=finish_case(p)
 open_case('paste-'+name,source)
 activate_body(COPYHTML,timeout=15)
 html=subprocess.run(['pbpaste'],capture_output=True,text=True).stdout
 close_case_windows()
 out[name]={'initial':initial,'clipboard':MD,'source':source,'html':html}
# undo immediately after paste
set_clipboard(MD)
p=open_case('paste-undo','abc')
activate_body(PASTE+'keystroke "z" using command down\ndelay .7\n'+SAVE,timeout=15)
out['undo-once']={'initial':'abc','clipboard':MD,'source':finish_case(p)}
# type X immediately after paste to locate caret
set_clipboard(MD)
p=open_case('paste-caret','abc')
activate_body(PASTE+'keystroke "X"\ndelay .4\n'+SAVE,timeout=15)
out['caret-type-after-paste']={'initial':'abc','clipboard':MD,'source':finish_case(p)}
open('/Users/devin/repos/typora-reverse-engineering/evidence/markdown-paste-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
print(json.dumps({k:v.get('source') for k,v in out.items()},indent=2,ensure_ascii=False))
