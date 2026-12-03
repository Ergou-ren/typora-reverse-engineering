import json
import sys
sys.path.insert(0, '/Users/devin/.local/typora-analysis')
from typora_harness import open_case, activate_body, finish_case

SAVE = 'keystroke "s" using command down\n delay 0.5\n'
UP = 'key code 126 using command down\n delay 0.3\n'
DOWN = 'key code 125\n delay 0.4\n'
BACKSPACE = 'key code 51\n delay 0.5\n'
ENTER = 'key code 36\n delay 0.8\n'


def type_text(text):
    return ''.join(f'keystroke "{char}"\n delay 0.16\n' for char in text) + 'delay 0.8\n'


def run(name, initial, body):
    path = open_case('blank-' + name, initial)
    result = activate_body(body + SAVE, timeout=35)
    if result.returncode:
        return {'error': result.stderr.strip()}
    return {'source': finish_case(path)}


cases = {
    'arrowdown1-type': ('abc\n\ndef', UP + DOWN + type_text('x')),
    'arrowdown2-type': ('abc\n\ndef', UP + DOWN + DOWN + type_text('x')),
    'arrowdown1-backspace': ('abc\n\ndef', UP + DOWN + BACKSPACE),
    'arrowdown1-enter': ('abc\n\ndef', UP + DOWN + ENTER),
    'multi-arrowdown1-type': ('abc\n\n\ndef', UP + DOWN + type_text('x')),
    'multi-arrowdown2-type': ('abc\n\n\ndef', UP + DOWN + DOWN + type_text('x')),
    'multi-backspace': ('abc\n\n\ndef', UP + DOWN + BACKSPACE),
    'multi-enter': ('abc\n\n\ndef', UP + DOWN + ENTER),
    'enter-after-newlines-2': ('abc\n\ndef', UP + DOWN + ENTER),
    'enter-after-newlines-3': ('abc\n\n\ndef', UP + DOWN + ENTER),
    'enter-after-newlines-4': ('abc\n\n\n\ndef', UP + DOWN + ENTER),
    'enter-after-newlines-5': ('abc\n\n\n\n\ndef', UP + DOWN + ENTER),
}

results = {}
for name, (initial, body) in cases.items():
    try:
        results[name] = run(name, initial, body)
    except Exception as error:
        results[name] = {'error': repr(error)}

print(json.dumps(results, indent=2, ensure_ascii=False))
with open('evidence/blank-line-probes.json', 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
