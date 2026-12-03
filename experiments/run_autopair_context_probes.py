import json
import sys
sys.path.insert(0, '/Users/devin/.local/typora-analysis')
from typora_harness import open_case, activate_body, finish_case

SAVE = 'keystroke "s" using command down\n delay 0.5\n'
START = 'key code 123 using command down\n delay 0.3\n'

def type_char(char):
    return f'keystroke "{char}"\n delay 0.5\n'

def run(name, initial, body):
    path = open_case('autopair-context-' + name, initial)
    result = activate_body(body + SAVE, timeout=30)
    if result.returncode:
        return {'error': result.stderr.strip()}
    return {'source': finish_case(path)}

cases = {
    'bracket-before-word': ('abc', START + type_char('[')),
    'bracket-before-close-bracket': (']abc', START + type_char('[')),
    'bracket-before-close-paren': (')abc', START + type_char('[')),
    'bracket-before-comma': (',abc', START + type_char('[')),
    'bracket-at-end-control': ('abc', type_char('[')),
    'paren-before-word': ('abc', START + type_char('(')),
    'paren-before-close-bracket': (']abc', START + type_char('(')),
    'paren-before-close-paren': (')abc', START + type_char('(')),
    'paren-before-comma': (',abc', START + type_char('(')),
    'paren-at-end-control': ('abc', type_char('(')),
}

results = {}
for name, (initial, body) in cases.items():
    try:
        results[name] = run(name, initial, body)
    except Exception as error:
        results[name] = {'error': repr(error)}

print(json.dumps(results, indent=2, ensure_ascii=False))
with open('/Users/devin/repos/typora-reverse-engineering/evidence/autopair-context-probes.json', 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
