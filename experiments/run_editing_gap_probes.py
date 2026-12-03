import json
import sys
sys.path.insert(0, '/Users/devin/.local/typora-analysis')
from typora_harness import open_case, activate_body, finish_case

SAVE = 'keystroke "s" using command down\n delay 0.5\n'
END = 'key code 125 using command down\n delay 0.25\n'
ENTER = 'key code 36\n delay 1.2\n'
SHIFT_ENTER = 'key code 36 using shift down\n delay 1.2\n'
BACKSPACE = 'key code 51\n delay 0.5\n'
UNDO = 'keystroke "z" using command down\n delay 0.8\n'
HASH = 'key code 20 using shift down\n delay 0.2\n'
SPACE = 'key code 49\n delay 0.15\n'


def type_text(text):
    return ''.join(f'keystroke "{char}"\n delay 0.16\n' for char in text) + 'delay 1.4\n'


def run(name, initial, body):
    path = open_case('gap-' + name, initial)
    result = activate_body(body + SAVE, timeout=35)
    if result.returncode:
        return {'error': result.stderr.strip()}
    return {'source': finish_case(path)}


cases = {
    'shift-enter-plain': ('abc', END + SHIFT_ENTER + type_text('def')),
    'enter-plain-control': ('abc', END + ENTER + type_text('def')),
    'shift-enter-twice': ('abc', END + SHIFT_ENTER + type_text('d') + SHIFT_ENTER + type_text('e')),
    'heading-enter-control': ('', HASH + SPACE + type_text('text') + ENTER),
    'undo-heading-enter': ('', HASH + SPACE + type_text('text') + ENTER + UNDO),
    'undo-enter-created-paragraph': ('abc', END + ENTER + type_text('x') + UNDO),
    'undo-deletion-caret-restore': ('abcx', END + BACKSPACE + UNDO + type_text('y')),
}

results = {}
for name, (initial, body) in cases.items():
    try:
        results[name] = run(name, initial, body)
    except Exception as error:
        results[name] = {'error': repr(error)}

print(json.dumps(results, indent=2, ensure_ascii=False))
with open('evidence/editing-gap-probes.json', 'w') as output:
    json.dump(results, output, indent=2, ensure_ascii=False)
