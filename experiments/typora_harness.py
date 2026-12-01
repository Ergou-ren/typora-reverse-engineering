import subprocess,time
from pathlib import Path

ROOT=Path('/Users/devin/repos/typora-ui-demo')

def run_osa(script, timeout=10):
    return subprocess.run(['osascript','-e',script],capture_output=True,text=True,timeout=timeout)

def window_names():
    r=run_osa('tell application "System Events" to tell process "Typora" to get name of windows')
    return [x.strip() for x in r.stdout.strip().split(',') if x.strip()]

def close_case_windows():
    script='''tell application "System Events"
tell process "Typora"
 repeat 60 times
  set names to name of windows
  set targetName to ""
  repeat with n in names
   if (n as string) starts with "case3-" then
    set targetName to n as string
    exit repeat
   end if
  end repeat
  if targetName is "" then exit repeat
  try
   if exists sheet 1 of window targetName then
    set bnames to name of buttons of sheet 1 of window targetName
    if bnames contains "OK" then click button "OK" of sheet 1 of window targetName
    delay 0.2
   end if
  end try
  try
   click button 1 of window targetName
   delay 0.25
  end try
  try
   if exists sheet 1 of window targetName then
    set bnames to name of buttons of sheet 1 of window targetName
    if bnames contains "Save" then
     click button "Save" of sheet 1 of window targetName
    else if bnames contains "OK" then
     click button "OK" of sheet 1 of window targetName
    end if
    delay 0.25
   end if
  end try
 end repeat
end tell
end tell'''
    run_osa(script,timeout=15)

def set_clipboard(text):
    subprocess.run(['bash','-lc','python3 -c "import sys;sys.stdout.write(sys.argv[1])" "$1" | pbcopy','sh',text],check=True)

def activate_body(body,timeout=10):
    script='tell application "Typora" to activate\ndelay 0.15\ntell application "System Events"\n'+body+'\nend tell'
    return run_osa(script,timeout=timeout)

def open_case(name,initial):
    close_case_windows()
    p=ROOT/f'case3-{name}.md'
    p.write_text(initial)
    subprocess.run(['open','-a','Typora',str(p)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    deadline=time.time()+5
    target=f'case3-{name}.md'
    while time.time()<deadline:
        names=window_names()
        if names and names[0]==target:
            return p
        time.sleep(0.2)
    raise RuntimeError(f'front window not target: {window_names()[:4]}')

def finish_case(p):
    time.sleep(0.5)
    data=p.read_text()
    close_case_windows()
    return data
