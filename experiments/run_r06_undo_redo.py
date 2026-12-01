# Evidence-preserving probe runner. H->S cases without explicit save are timing-sensitive;
# use the machine-readable R06 results file for the authoritative accepted outputs.
import sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case

T='keystroke "/" using command down\n delay 0.75\n'
SAVE='keystroke "s" using command down\n delay 0.25\n'
END='key code 125 using command down\n delay 0.15\n'

def typ(c, hybrid=True):
    # Hybrid edits need time to synchronize before mode switching; source edits are fast in practice.
    return END + f'keystroke "{c}"\n delay ' + ('1.25\n' if hybrid else '0.35\n')

def undo(n=1):
    return ''.join('keystroke "z" using command down\n delay 0.45\n' for _ in range(n))

def redo(n=1):
    return ''.join('keystroke "z" using {command down, shift down}\n delay 0.45\n' for _ in range(n))

def run(name,body):
    p=open_case('r06-'+name,'abc')
    r=activate_body(body+SAVE,timeout=35)
    if r.returncode:
        print(name,'ERROR',r.stderr.strip())
        return
    print(name,repr(finish_case(p)))

cases={
 # Same-mode multi-step editing: are undo steps separate and LIFO?
 'b-h-xy-control': typ('x',True)+typ('y',True),
 'b-s-xy-control': T+typ('x',False)+typ('y',False),
 'b-hx-sy-control': typ('x',True)+T+typ('y',False),
 'b-sy-hx-control': T+typ('y',False)+T+typ('x',True),

 'b-h-two-undo1': typ('x',True)+typ('y',True)+undo(1),
 'b-h-two-undo2': typ('x',True)+typ('y',True)+undo(2),
 'b-s-two-undo1': T+typ('x',False)+typ('y',False)+undo(1),
 'b-s-two-undo2': T+typ('x',False)+typ('y',False)+undo(2),

 # Cross-mode multi-step ordering after returning to hybrid.
 'b-hx-sy-exit-undo1': typ('x',True)+T+typ('y',False)+T+undo(1),
 'b-hx-sy-exit-undo2': typ('x',True)+T+typ('y',False)+T+undo(2),
 'b-sy-hx-undo1': T+typ('y',False)+T+typ('x',True)+undo(1),
 'b-sy-hx-undo2': T+typ('y',False)+T+typ('x',True)+undo(2),

 # Redo behavior controls and cross-mode boundaries.
 'b-h-redo-same': typ('x',True)+undo(1)+redo(1),
 'b-h-redo-cross-hs': typ('x',True)+undo(1)+T+redo(1),
 'b-s-redo-cross-sh': T+typ('y',False)+undo(1)+T+redo(1),

 # Save point and redo invalidation.
 'b-save-point-undo2': typ('x',True)+SAVE+' delay 0.3\n'+typ('y',True)+undo(2),
 'b-redo-clear-after-new-edit': typ('x',True)+undo(1)+typ('z',True)+redo(1),

 # Mode switching alone should not consume/create an undo step.
 'b-toggle-noop-undo': typ('x',True)+T+T+undo(1),
}
for name,body in cases.items():
    try: run(name,body)
    except Exception as e: print(name,'ERROR',repr(e))
