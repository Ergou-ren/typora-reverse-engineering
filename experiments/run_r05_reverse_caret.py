import sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,set_clipboard,activate_body,finish_case

def probe(n):
 set_clipboard('|')
 p=open_case(f'r05-rev-{n}','aa **bb** cc')
 arrows='\n'.join(['key code 124\n delay 0.03']*n)
 body=f'''
 keystroke "/" using command down
 delay 0.7
 key code 126 using command down
 delay 0.2
 {arrows}
 keystroke "/" using command down
 delay 0.7
 keystroke "v" using command down
 delay 1.3
 keystroke "s" using command down
 '''
 activate_body(body,timeout=18)
 s=finish_case(p)
 print(n,s.index('|') if '|' in s else None,repr(s))
for n in [0,3,6,7,9,11,13]: probe(n)
