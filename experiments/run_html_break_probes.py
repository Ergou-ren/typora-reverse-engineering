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
    'table-br': '| A |\n| --- |\n| x**ab<br />cd** |',
    'table-br-no-space': '| A |\n| --- |\n| x<br>y |',
    'plain-br': 'x<br />y',
}
results = {}
for name, initial in cases.items():
    try:
        close_case_windows()
        set_clipboard('SENTINEL')
        path = open_case('html-break-' + name, initial)
        result = activate_body(COPY_HTML, timeout=20)
        copied = subprocess.run(['pbpaste'], capture_output=True, text=True).stdout
        close_case_windows()
        results[name] = {'source': path.read_text(), 'html': copied} if not result.returncode else {'error': result.stderr.strip()}
    except Exception as error:
        results[name] = {'error': repr(error)}

output_path = 'evidence/html-break-probes.json'
with open(output_path, 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
print(json.dumps(results, indent=2, ensure_ascii=False))
