import subprocess,time,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import ROOT,close_case_windows,window_names,set_clipboard,activate_body

def open_bytes(name,data):
 close_case_windows()
 p=ROOT/f'case3-{name}.md'
 p.write_bytes(data)
 subprocess.run(['open','-a','Typora',str(p)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 target=f'case3-{name}.md'
 deadline=time.time()+5
 while time.time()<deadline:
  names=window_names()
  if names and names[0]==target: return p
  time.sleep(.2)
 raise RuntimeError(window_names()[:3])

def finish(p):
 time.sleep(.5); data=p.read_bytes(); close_case_windows(); return data

set_clipboard('X')
# CRLF source edit
p=open_bytes('crlf-source',b'a\r\nb\r\n')
activate_body('''
 keystroke "/" using command down
 delay 0.6
 key code 125 using command down
 delay 0.15
 keystroke "v" using command down
 delay 0.5
 keystroke "s" using command down
''',timeout=14)
print('crlf-source',repr(finish(p)))
# LF trailing newline hybrid edit
p=open_bytes('lf-trailing',b'abc\n')
activate_body('''
 key code 125 using command down
 delay 0.15
 keystroke "v" using command down
 delay 0.8
 keystroke "s" using command down
''',timeout=12)
print('lf-trailing',repr(finish(p)))
# no trailing newline hybrid edit
p=open_bytes('lf-no-trailing',b'abc')
activate_body('''
 key code 125 using command down
 delay 0.15
 keystroke "v" using command down
 delay 0.8
 keystroke "s" using command down
''',timeout=12)
print('lf-no-trailing',repr(finish(p)))
