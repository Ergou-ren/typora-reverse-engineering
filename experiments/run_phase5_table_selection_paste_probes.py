import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from typora_harness import open_case, activate_body, finish_case, set_clipboard

OUT = Path('/Users/devin/repos/typora-reverse-engineering/evidence/phase5-table-selection-paste-probes.json')
PASTE = 'keystroke "v" using command down\ndelay .8\n'
SAVE = 'keystroke "s" using command down\ndelay .5\n'
SELECT_ALL = 'keystroke "a" using command down\ndelay .3\n'
CLIP = 'X'

STATIC_TEXTS_JXA = r'''
function run() {
 const se=Application('System Events')
 const win=se.processes.byName('Typora').windows[0]
 const out=[]
 function aval(el,name){try{return el.attributes.byName(name).value()}catch(e){return undefined}}
 function walk(el){
  let role=''
  try{role=el.role()}catch(e){}
  if(role==='AXStaticText') out.push({value:aval(el,'AXValue'),pos:aval(el,'AXPosition'),size:aval(el,'AXSize')})
  let n=0
  try{n=el.uiElements().length}catch(e){}
  for(let i=0;i<n;i++) walk(el.uiElements()[i])
 }
 walk(win)
 return JSON.stringify(out)
}
'''

DISMISS_LICENSE_JXA = r'''
function run() {
 const se=Application('System Events')
 if (!se.processes.byName('Typora').exists()) return false
 const win=se.processes.byName('Typora').windows[0]
 function walk(el){
  try{if(el.role()==='AXButton' && el.title()==='Not Now'){el.actions.byName('AXPress').perform();return true}}catch(e){}
  let n=0
  try{n=el.uiElements().length}catch(e){}
  for(let i=0;i<n;i++){try{if(walk(el.uiElements()[i]))return true}catch(e){}}
  return false
 }
 return walk(win)
}
'''


def run_jxa(source, timeout=8):
    path = Path('/tmp/typora-phase5-probe.js')
    path.write_text(source)
    return subprocess.run(['osascript', '-l', 'JavaScript', str(path)], capture_output=True, text=True, timeout=timeout)


def dismiss_license():
    run_jxa(DISMISS_LICENSE_JXA, timeout=4)


def static_texts():
    result = run_jxa(STATIC_TEXTS_JXA)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or 'accessibility query failed')
    return json.loads(result.stdout or '[]')


def wait_for_texts(targets, timeout=8):
    deadline = time.time() + timeout
    seen = []
    while time.time() < deadline:
        try:
            seen = static_texts()
        except Exception:
            seen = []
        if all(any(item.get('value') == target for item in seen) for target in targets):
            return seen
        time.sleep(0.25)
    raise RuntimeError(f'texts not rendered: {targets}; saw {[item.get("value") for item in seen]}')


def point_for(texts, target, fraction):
    matches = [item for item in texts if item.get('value') == target]
    if not matches:
        raise RuntimeError(f'text not found: {target}')
    item = matches[0]
    x = item['pos'][0] + item['size'][0] * fraction
    y = item['pos'][1] + item['size'][1] / 2
    return int(x), int(y)


def select_text_range(start_text, end_text, start_fraction=1.0, end_fraction=0.5, reverse=False):
    texts = wait_for_texts([start_text, end_text])
    sx, sy = point_for(texts, start_text, start_fraction)
    ex, ey = point_for(texts, end_text, end_fraction)
    if reverse:
        subprocess.run(['cliclick', f'c:{ex},{ey}', 'w:180', 'kd:shift', f'c:{sx},{sy}', 'ku:shift'], check=True)
    else:
        subprocess.run(['cliclick', f'c:{sx},{sy}', 'w:180', 'kd:shift', f'c:{ex},{ey}', 'ku:shift'], check=True)
    time.sleep(0.3)
    return {
        'method': 'accessibility-static-text-click-then-shift-click' + ('-reverse' if reverse else ''),
        'start': {'text': start_text, 'fraction': start_fraction, 'point': [sx, sy]},
        'end': {'text': end_text, 'fraction': end_fraction, 'point': [ex, ey]},
    }


def select_all_repeat(count):
    return {
        'method': f'keyboard-command-a-x{count}',
        'script': SELECT_ALL * count,
    }


def run_case(name, initial, selection):
    rows = {}
    for mode, extra in [('caret', 'keystroke "Z"\ndelay .3\n'), ('undo', 'keystroke "z" using command down\ndelay .5\n')]:
        set_clipboard(CLIP)
        path = open_case(f'phase5-{name}-{mode}', initial)
        dismiss_license()
        if 'script' in selection:
            selection_meta = {key: value for key, value in selection.items() if key != 'script'}
            script = selection['script']
        else:
            selection_meta = select_text_range(**selection)
            script = ''
        activate_body(script + PASTE + extra + SAVE, timeout=16)
        rows[f'{name}-{mode}'] = {
            'initial': initial,
            'clipboard': CLIP,
            'mode': mode,
            'selection': selection_meta,
            'source': finish_case(path),
        }
    return rows


TWO_TABLES = '| aa | bb |\n| - | - |\n| cc | dd |\n\n| xx | yy |\n| - | - |\n| uu | vv |\n'
OUTSIDE_TABLE = 'before\n\n| aa | bb |\n| - | - |\n| cc | dd |\n| ee | ff |\n\nafter\n'
ACROSS_PARAGRAPH = '| aa | bb |\n| - | - |\n| cc | dd |\n\nmiddle\n\n| xx | yy |\n| - | - |\n| uu | vv |\n'
TABLE_ONLY = '| aa | bb |\n| - | - |\n| cc | dd |\n'
TABLE_LEADING = '| aa | bb |\n| - | - |\n| cc | dd |\n\nafter\n'

CASES = [
    ('table-to-second-table', TWO_TABLES, {'start_text': 'cc', 'end_text': 'uu', 'start_fraction': 1.0, 'end_fraction': 0.5}),
    ('outside-to-table', OUTSIDE_TABLE, {'start_text': 'before', 'end_text': 'dd', 'start_fraction': 1.0, 'end_fraction': 0.5}),
    ('table-across-paragraph', ACROSS_PARAGRAPH, {'start_text': 'cc', 'end_text': 'uu', 'start_fraction': 1.0, 'end_fraction': 0.5}),
    ('table-only-visible-whole-document', TABLE_ONLY, {'start_text': 'aa', 'end_text': 'dd', 'start_fraction': 0.0, 'end_fraction': 1.0, 'reverse': True}),
    ('table-leading-visible-whole-document', TABLE_LEADING, {'start_text': 'aa', 'end_text': 'after', 'start_fraction': 0.0, 'end_fraction': 1.0, 'reverse': True}),
]

out = {
    'metadata': {
        'probe': 'phase5-table-selection-paste',
        'typoraVersion': '1.14.18 (build 7793)',
        'platform': 'macOS arm64',
        'clipboard': CLIP,
        'notes': [
            'Range selection uses accessibility static-text geometry: click the start boundary, then Shift-click the endpoint.',
            'Visible whole-document probes use reverse click/Shift-click range selection. Supplemental keyboard Command+A probes are recorded separately because table-cell Command+A may select only cell content; the no-click keyboard probes are inconsistent and are not used for conclusions.',
        ],
    }
}

for name, initial, selection in CASES:
    try:
        out.update(run_case(name, initial, selection))
    except Exception as error:
        out[name + '-probe-error'] = {'initial': initial, 'selection': selection, 'error': str(error)}

for base, initial in [('table-only-whole-document', TABLE_ONLY), ('table-leading-whole-document', TABLE_LEADING)]:
    for count in (1, 2):
        name = f'{base}-cmd-a-{count}'
        try:
            out.update(run_case(name, initial, select_all_repeat(count)))
        except Exception as error:
            out[name + '-probe-error'] = {'initial': initial, 'error': str(error)}

print(json.dumps(out, indent=2, ensure_ascii=False))
OUT.write_text(json.dumps(out, indent=2, ensure_ascii=False))
