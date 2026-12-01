import sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,set_clipboard,activate_body,finish_case

def run(name,initial,body,marker=''):
    if marker: set_clipboard(marker)
    p=open_case(name,initial)
    activate_body(body,timeout=18)
    return finish_case(p)

paste_end='''
 key code 125 using command down
 delay 0.15
 keystroke "v" using command down
'''
save='keystroke "s" using command down\n'
toggle='keystroke "/" using command down\n delay 0.6\n'
undo='keystroke "z" using command down\n delay 0.35\n'
redo='keystroke "z" using {command down, shift down}\n delay 0.35\n'

def hpaste(delay): return paste_end+f' delay {delay}\n '+toggle
def spaste(delay): return toggle+paste_end+f' delay {delay}\n '+toggle
cases=[
 ('h-fast-toggle-no-undo','abc',hpaste(0.2)+save,'X'),
 ('h-slow-toggle-no-undo','abc',hpaste(1.2)+save,'X'),
 ('h-slow-toggle-undo-source','abc',hpaste(1.2)+undo+save,'X'),
 ('h-edit-roundtrip-undo-hybrid','abc',hpaste(1.2)+toggle+undo+save,'X'),
 ('h-undo-enter-source-redo','abc',paste_end+' delay 1.2\n '+undo+toggle+redo+save,'X'),
 ('s-fast-toggle-no-undo','abc',spaste(0.2)+save,'Y'),
 ('s-slow-toggle-no-undo','abc',spaste(1.2)+save,'Y'),
 ('s-slow-toggle-undo-hybrid','abc',spaste(1.2)+undo+save,'Y'),
 ('s-undo-exit-redo-hybrid','abc',toggle+paste_end+' delay 1.2\n '+undo+toggle+redo+save,'Y'),
 ('save-then-roundtrip-undo','abc',paste_end+' delay 1.2\n keystroke "s" using command down\n delay 0.4\n '+toggle+toggle+undo+save,'X'),
]
for c in cases:
    try: print(c[0],repr(run(*c)))
    except Exception as e: print(c[0],'ERROR',repr(e))
