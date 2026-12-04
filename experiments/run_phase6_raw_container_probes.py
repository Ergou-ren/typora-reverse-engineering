import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from typora_harness import open_case, activate_body, finish_case, set_clipboard

OUT = Path('/Users/devin/repos/typora-reverse-engineering/evidence/phase6-raw-container-probes.json')
PASTE = 'keystroke "v" using command down\ndelay .8\n'
SAVE = 'keystroke "s" using command down\ndelay .5\n'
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
    path = Path('/tmp/typora-phase6-probe.js')
    path.write_text(source)
    return subprocess.run(['osascript', '-l', 'JavaScript', str(path)], capture_output=True, text=True, timeout=timeout)

def static_texts():
    result = run_jxa(STATIC_TEXTS_JXA)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or 'accessibility query failed')
    return json.loads(result.stdout or '[]')

def wait_for_text(target, timeout=8):
    deadline = time.time() + timeout
    seen = []
    while time.time() < deadline:
        try: seen = static_texts()
        except Exception: seen = []
        if any((item.get('value') or '').find(target) >= 0 for item in seen): return seen
        time.sleep(0.25)
    raise RuntimeError(f'text not rendered: {target}; saw {[item.get("value") for item in seen]}')

def wait_for_all_texts(targets, timeout=10):
    deadline = time.time() + timeout
    seen = []
    while time.time() < deadline:
        try: seen = static_texts()
        except Exception: seen = []
        if all(any((item.get('value') or '').find(target) >= 0 for item in seen) for target in targets): return seen
        time.sleep(0.25)
    raise RuntimeError(f'texts not rendered: {targets}; saw {[item.get("value") for item in seen]}')

def wait_for_exact_text(target, timeout=10):
    deadline = time.time() + timeout
    seen = []
    while time.time() < deadline:
        try: seen = static_texts()
        except Exception: seen = []
        if any(item.get('value') == target for item in seen): return seen
        time.sleep(0.25)
    raise RuntimeError(f'exact text not rendered: {target}; saw {[item.get("value") for item in seen]}')

def find_text(texts, target):
    matches = [item for item in texts if (item.get('value') or '').find(target) >= 0]
    if not matches: raise RuntimeError(f'text not found: {target}')
    return matches[0]

def click_point(x, y, shift=False):
    args = ['cliclick']
    if shift: args += ['kd:shift']
    args += [f'c:{int(x)},{int(y)}']
    if shift: args += ['ku:shift']
    subprocess.run(args, check=True)
    time.sleep(0.3)

def run_math_start():
    initial = '$$\nabc\n$$\nafter\n'
    clip = 'X'
    rows = {}
    focus_clip = 'Q'
    set_clipboard(focus_clip)
    focus_path = open_case('phase6-math-caret-focus', initial)
    run_jxa(DISMISS_LICENSE_JXA, timeout=4)
    texts = wait_for_exact_text('c')
    abc = max([item for item in texts if item.get('value') == 'c'], key=lambda item: item['pos'][1])
    fx, fy = abc['pos'][0] + abc['size'][0], abc['pos'][1] + abc['size'][1] / 2
    click_point(fx, fy)
    activate_body(PASTE + SAVE, timeout=16)
    rows['math-caret-accessibility-focus'] = {'initial': initial, 'clipboard': focus_clip, 'caret': {'method': 'accessibility-click-after-math-text', 'point': [fx, fy], 'abcNode': abc}, 'source': finish_case(focus_path)}
    for mode, extra in [('caret', 'keystroke "Z"\ndelay .3\n'), ('undo', 'keystroke "z" using command down\ndelay .5\n')]:
        set_clipboard(clip)
        path = open_case(f'phase6-math-start-{mode}', initial)
        run_jxa(DISMISS_LICENSE_JXA, timeout=4)
        texts = wait_for_exact_text('c')
        abc = max([item for item in texts if item.get('value') == 'c'], key=lambda item: item['pos'][1])
        after = find_text(texts, 'after')
        # MathJax exposes abc without an AXSize; use its visual origin plus a short text-width offset.
        sx, sy = abc['pos'][0] + abc['size'][0], abc['pos'][1] + abc['size'][1] / 2
        ex, ey = after['pos'][0] + after['size'][0], after['pos'][1] + after['size'][1] / 2
        click_point(sx, sy)
        click_point(ex, ey, shift=True)
        method = {'method': 'accessibility-click-after-math-text-then-shift-click-after-following-paragraph', 'startPoint': [sx, sy], 'endPoint': [ex, ey], 'abcNode': abc, 'afterNode': after}
        activate_body(PASTE + extra + SAVE, timeout=16)
        rows[f'math-start-accessibility-{mode}'] = {'initial': initial, 'clipboard': clip, 'mode': mode, 'selection': method, 'source': finish_case(path)}
    return rows

def run_html_paste():
    initial = '<pre>\n$$\nabc\n$$\n</pre>\n'
    clip = 'x\n$$\ny'
    set_clipboard(clip)
    path = open_case('phase6-html-math-shaped-accessibility', initial)
    run_jxa(DISMISS_LICENSE_JXA, timeout=4)
    texts = wait_for_text('abc')
    block = find_text(texts, 'abc')
    # The pre content is one AXStaticText node; the abc line is its middle visual line.
    x = block['pos'][0] + 20
    y = block['pos'][1] + block['size'][1] / 2
    click_point(x, y)
    activate_body(PASTE + SAVE, timeout=16)
    return {'html-math-shaped-accessibility-caret': {'initial': initial, 'clipboard': clip, 'caret': {'method': 'accessibility-click-interior-of-pre-static-text', 'point': [x, y], 'node': block}, 'source': finish_case(path)}}

out = {'metadata': {'probe': 'phase6-raw-container-ownership-evidence', 'typoraVersion': '1.14.18 (build 7793)', 'platform': 'macOS arm64', 'notes': ['Accessibility static-text geometry is used instead of keyboard find because rendered math and raw HTML text are not reliably focused by keyboard search.', 'Typeset MathJax decomposes math text into glyph-level accessibility nodes; the caret probe can focus the math content, but cross-boundary selection serialization exposes MathJax internals and is not reliable enough to establish Typora containment semantics.']}}
try: out.update(run_math_start())
except Exception as error: out['math-start-probe-error'] = {'error': str(error)}
try: out.update(run_html_paste())
except Exception as error: out['html-math-shaped-probe-error'] = {'error': str(error)}
OUT.write_text(json.dumps(out, indent=2, ensure_ascii=False))
print(json.dumps(out, indent=2, ensure_ascii=False))
