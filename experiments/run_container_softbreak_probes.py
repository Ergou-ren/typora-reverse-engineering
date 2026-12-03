import json, subprocess, sys
sys.path.insert(0, '/Users/devin/.local/typora-analysis')
from typora_harness import open_case, activate_body, close_case_windows, set_clipboard

END = 'key code 125 using command down\n delay 0.25\n'
COPY_ALL = 'keystroke "a" using command down\n delay 0.25\ntell process "Typora"\nclick menu item "Copy as Plain Text" of menu 1 of menu bar item "Edit" of menu bar 1\nend tell\n delay 0.8\n'


def copied_text(name, initial):
    close_case_windows()
    set_clipboard('SENTINEL')
    path = open_case('soft-container-' + name, initial)
    result = activate_body(END + COPY_ALL, timeout=20)
    close_case_windows()
    if result.returncode:
        return {'error': result.stderr.strip()}
    copied = subprocess.run(['pbpaste'], capture_output=True, text=True).stdout
    return {'source': path.read_text(), 'copied': copied}

cases = {
    'plain-control': '**abc\ndef**',
    'quote-strong-softbreak': '> **abc\n> def**',
    'list-strong-softbreak': '- **abc\n  def**',
    'nested-quote-link-softbreak': '>> [ab\n>> cd](https://example.com)',
}
results = {}
for name, initial in cases.items():
    try:
        results[name] = copied_text(name, initial)
    except Exception as error:
        results[name] = {'error': repr(error)}
output_path = 'evidence/container-softbreak-probes.json'
try:
    with open(output_path) as existing_file:
        existing = json.load(existing_file)
except FileNotFoundError:
    existing = {}
for key in ('table-cell-shiftenter-typed', 'table-cell-strong-across-br-copy'):
    if key in existing and key not in results:
        results[key] = existing[key]
with open(output_path, 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
print(json.dumps(results, indent=2, ensure_ascii=False))
