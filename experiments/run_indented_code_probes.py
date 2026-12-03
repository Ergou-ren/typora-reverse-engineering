import json, subprocess, sys
sys.path.insert(0, '/Users/devin/.local/typora-analysis')
from typora_harness import open_case, activate_body, close_case_windows, set_clipboard

COPY_HTML = '''key code 125 using command down
 delay 0.2
keystroke "a" using command down
 delay 0.2
tell process "Typora"
click menu item "Copy as HTML Code" of menu 1 of menu bar item "Edit" of menu bar 1
end tell
delay 0.8
'''

cases = {
    'simple': 'before\n\n    code<br>line\n    next **literal**\n\nafter',
    'extra-indent': '    x\n      indented\n    y',
}
results = {}
for name, initial in cases.items():
    try:
        close_case_windows()
        set_clipboard('SENTINEL')
        path = open_case('indented-code-' + name, initial)
        result = activate_body(COPY_HTML, timeout=20)
        copied = subprocess.run(['pbpaste'], capture_output=True, text=True).stdout
        close_case_windows()
        results[name] = {'source': path.read_text(), 'html': copied} if not result.returncode else {'error': result.stderr.strip()}
    except Exception as error:
        results[name] = {'error': repr(error)}

with open('evidence/indented-code-probes.json', 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
print(json.dumps(results, indent=2, ensure_ascii=False))
