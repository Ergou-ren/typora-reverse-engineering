import json, sys
sys.path.insert(0, '/Users/devin/.local/typora-analysis')
from typora_harness import open_case, activate_body, finish_case

END = 'key code 125 using command down\n delay 0.25\n'
ENTER = 'key code 36\n delay 0.8\n'
BACKSPACE = 'key code 51\n delay 0.5\n'
SAVE = 'keystroke "s" using command down\n delay 0.5\n'

def run(name, initial, body):
    path = open_case('listquote-boundary-' + name, initial)
    result = activate_body(body + SAVE, timeout=30)
    if result.returncode:
        return {'error': result.stderr.strip()}
    return {'source': finish_case(path)}

initial = '- parent\n  > quote\n  > '
cases = {
    'empty-after-nonempty-enter-type': run('enter', initial, END + ENTER + 'keystroke "x"\n delay 0.5\n'),
    'empty-after-nonempty-backspace-type': run('backspace', initial, END + BACKSPACE + 'keystroke "x"\n delay 0.5\n'),
}
print(json.dumps(cases, indent=2, ensure_ascii=False))
with open('evidence/list-quote-boundary-probes.json', 'w') as output:
    json.dump(cases, output, indent=2, ensure_ascii=False)
