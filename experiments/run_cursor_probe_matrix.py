import sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,set_clipboard,activate_body,finish_case

def probe(kind,base,n):
 set_clipboard('|')
 p=open_case(f'cp-{kind}-{n}',base)
 arrows='\n'.join(['key code 124\n delay 0.03']*n)
 body=f'''
 key code 126 using command down
 delay 0.2
 {arrows}
 keystroke "/" using command down
 delay 0.6
 keystroke "v" using command down
 delay 0.25
 keystroke "s" using command down
 '''
 activate_body(body,timeout=15)
 s=finish_case(p)
 print(kind,n,s.index('|') if '|' in s else None,repr(s))
for n in [0,2,3,4]: probe('heading','# abc',n)
for n in [0,2,3,4]: probe('list','- ab',n)
for n in [0,1]: probe('link','[x](u)',n)
