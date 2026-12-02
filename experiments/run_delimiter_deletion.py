import json,sys,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent))
from typora_harness import open_case,activate_body,finish_case

RIGHT=124
BACKSPACE=51
FORWARD_DELETE=117

def arrows(n):
    return '\n'.join(['key code 124\n delay 0.04']*n)

def probe(case_id,base,position,key,insert=False):
    p=open_case('del-'+case_id,base)
    if insert:
        edit='keystroke "X"\n delay 1.2\n'
    else:
        edit=f'key code {key}\n delay 0.9\n'
    body=f'''
key code 126 using command down
 delay 0.2
{arrows(position)}
 delay 0.2
{edit}
keystroke "s" using command down
 delay 0.4
'''
    r=activate_body(body,timeout=15)
    result=finish_case(p)
    return {
        'id':case_id,'base':base,'position':position,
        'key':'insert-x' if insert else ('backspace' if key==BACKSPACE else 'forward-delete'),
        'result':result,'returncode':r.returncode,'stderr':r.stderr.strip(),
    }

cases=[]
# Control: validate hybrid caret movement and insertion synchronization.
cases.append(('strong-control-insert-pos6','aa **bb** cc',6,0,True))
# Strong opening/closing delimiter probes. Positions use R05 logical source stops.
cases += [
 ('strong-bs-open1','aa **bb** cc',4,BACKSPACE,False),
 ('strong-bs-open2','aa **bb** cc',5,BACKSPACE,False),
 ('strong-fd-open1','aa **bb** cc',3,FORWARD_DELETE,False),
 ('strong-fd-open2','aa **bb** cc',4,FORWARD_DELETE,False),
 ('strong-bs-close1','aa **bb** cc',8,BACKSPACE,False),
 ('strong-bs-close2','aa **bb** cc',9,BACKSPACE,False),
 ('strong-fd-close1','aa **bb** cc',7,FORWARD_DELETE,False),
 ('strong-fd-close2','aa **bb** cc',8,FORWARD_DELETE,False),
]
# Inline code single-backtick deletion probes.
cases += [
 ('code-fd-open','`bc`',0,FORWARD_DELETE,False),
 ('code-bs-open','`bc`',1,BACKSPACE,False),
 ('code-fd-close','`bc`',3,FORWARD_DELETE,False),
 ('code-bs-close','`bc`',4,BACKSPACE,False),
]
# Link delimiter/metadata deletion probes.
cases += [
 ('link-fd-open-bracket','[x](u)',0,FORWARD_DELETE,False),
 ('link-bs-open-bracket','[x](u)',1,BACKSPACE,False),
 ('link-fd-close-bracket','[x](u)',2,FORWARD_DELETE,False),
 ('link-bs-close-bracket','[x](u)',3,BACKSPACE,False),
 ('link-fd-open-paren','[x](u)',3,FORWARD_DELETE,False),
 ('link-bs-open-paren','[x](u)',4,BACKSPACE,False),
 ('link-fd-close-paren','[x](u)',5,FORWARD_DELETE,False),
 ('link-bs-close-paren','[x](u)',6,BACKSPACE,False),
]

results=[]
for case in cases:
    try:
        result=probe(*case)
    except Exception as e:
        result={'id':case[0],'error':repr(e)}
    print(result['id'],repr(result.get('result')),result.get('error',''))
    results.append(result)

out=Path('evidence/r05-delimiter-deletion-results.json')
out.write_text(json.dumps(results,indent=2,ensure_ascii=False))
print('wrote',out)
