import sys,subprocess,time
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,set_clipboard,activate_body,close_case_windows

def probe(tag,base,n,m):
 set_clipboard('SENTINEL')
 p=open_case('r05-selcopy-'+tag,base)
 arrows='\n'.join(['key code 124\n delay 0.03']*n)
 sel='\n'.join(['key code 124 using shift down\n delay 0.04']*m)
 body=f'''
 key code 126 using command down
 delay 0.2
 {arrows}
 {sel}
 delay 0.2
 keystroke "/" using command down
 delay 0.7
 keystroke "c" using command down
 delay 0.3
'''
 r=activate_body(body,timeout=18)
 time.sleep(.3)
 copied=subprocess.check_output(['pbpaste']).decode('utf-8','replace')
 close_case_windows()
 print(tag,'base',repr(base),'n',n,'m',m,'copied',repr(copied),'rc',r.returncode)

probe('plain-1-2','abcdef',1,2)
probe('bold-0-2','aa **bb** cc',0,2)
probe('bold-2-2','aa **bb** cc',2,2)
probe('bold-3-2','aa **bb** cc',3,2)
probe('bold-0-8','aa **bb** cc',0,8)
