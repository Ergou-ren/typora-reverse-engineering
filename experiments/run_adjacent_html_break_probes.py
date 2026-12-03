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
COPY_PLAIN = '''key code 125 using command down
 delay 0.2
keystroke "a" using command down
 delay 0.2
tell process "Typora"
click menu item "Copy as Plain Text" of menu 1 of menu bar item "Edit" of menu bar 1
end tell
delay 0.8
'''

cases = {
    'plain-single-br': 'x<br />y',
    'plain-adjacent-br': 'x<br /><br />y',
}
results = {}
for name, initial in cases.items():
    try:
        close_case_windows()
        path = open_case('html-break-adjacent-' + name, initial)
        result = activate_body(COPY_HTML, timeout=20)
        html = subprocess.run(['pbpaste'], capture_output=True, text=True).stdout if not result.returncode else None
        close_case_windows()
        path = open_case('html-break-adjacent-' + name, initial)
        result = activate_body(COPY_PLAIN, timeout=20)
        plain = subprocess.run(['pbpaste'], capture_output=True, text=True).stdout if not result.returncode else None
        close_case_windows()
        results[name] = {'source': path.read_text(), 'html': html, 'plain': plain}
    except Exception as error:
        results[name] = {'error': repr(error)}

with open('evidence/adjacent-html-break-probes.json', 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
print(json.dumps(results, indent=2, ensure_ascii=False))
