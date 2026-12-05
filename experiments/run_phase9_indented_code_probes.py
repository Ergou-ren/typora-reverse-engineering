import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from typora_harness import open_case, activate_body, finish_case, set_clipboard

OUT = Path('/Users/devin/repos/typora-reverse-engineering/evidence/phase9-indented-code-probes.json')
PASTE_SAVE = 'keystroke "v" using command down\ndelay .8\nkeystroke "s" using command down\ndelay .5\n'
STATIC_TREE_JXA = r'''
function run() {
 const se=Application('System Events')
 const win=se.processes.byName('Typora').windows[0]
 const out=[]
 function aval(el,name){try{return el.attributes.byName(name).value()}catch(e){return undefined}}
 function parents(el){
  const rows=[]; let cur=el
  for(let depth=0;depth<4&&cur;depth++){
   let role=''
   try{role=cur.role()}catch(e){}
   rows.push({role,pos:aval(cur,'AXPosition'),size:aval(cur,'AXSize')})
   try{cur=cur.attributes.byName('AXParent').value()}catch(e){cur=null}
  }
  return rows
 }
 function walk(el){
  let role=''
  try{role=el.role()}catch(e){}
  if(role==='AXStaticText') out.push({value:aval(el,'AXValue'),pos:aval(el,'AXPosition'),size:aval(el,'AXSize'),parents:parents(el)})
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
    path = Path('/tmp/typora-phase9-probe.js')
    path.write_text(source)
    return subprocess.run(['osascript', '-l', 'JavaScript', str(path)], capture_output=True, text=True, timeout=timeout)

def static_texts():
    result = run_jxa(STATIC_TREE_JXA)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or 'accessibility query failed')
    return json.loads(result.stdout or '[]')

def wait_for_texts(targets, timeout=8):
    deadline = time.time() + timeout
    seen = []
    while time.time() < deadline:
        try: seen = static_texts()
        except Exception: seen = []
        if all(any((item.get('value') or '').find(target) >= 0 for item in seen) for target in targets): return seen
        time.sleep(0.25)
    raise RuntimeError(f'texts not rendered: {targets}; saw {[item.get("value") for item in seen]}')

def exact_text(texts, target):
    matches = [item for item in texts if item.get('value') == target]
    if not matches: raise RuntimeError(f'exact text not found: {target}; saw {[item.get("value") for item in texts]}')
    return matches[0]

def parent_signature(item):
    parent = (item.get('parents') or [None])[1]  # parents[0] is the static text itself
    if not parent: return None
    return json.dumps(parent, sort_keys=True)

def click_point(x, y):
    subprocess.run(['cliclick', f'c:{int(x)},{int(y)}'], check=True)
    time.sleep(0.3)

def render_case(name, initial, targets):
    path = open_case(name, initial)
    run_jxa(DISMISS_LICENSE_JXA, timeout=4)
    texts = wait_for_texts(targets)
    items = {target: exact_text(texts, target) for target in targets}
    return path, texts, items

def probe_render_grouping():
    initial = '    code\n\n    more\n\nafter\n'
    path, texts, items = render_case('phase9-indented-blank-grouping', initial, ['code', 'more', 'after'])
    code_parent = parent_signature(items['code'])
    more_parent = parent_signature(items['more'])
    after_parent = parent_signature(items['after'])
    return {'indented-blank-continuation-render-grouping': {
        'initial': initial,
        'staticTexts': [item for item in texts if item.get('value') in {'code', 'more', 'after', '​'}],
        'sameImmediateParentForCodeAndMore': code_parent is not None and code_parent == more_parent,
        'afterUsesDifferentParent': after_parent != code_parent,
        'codeParent': json.loads(code_parent) if code_parent else None,
        'moreParent': json.loads(more_parent) if more_parent else None,
        'afterParent': json.loads(after_parent) if after_parent else None,
        'sourceAfterOpen': finish_case(path),
    }}

def probe_exit_boundary():
    initial = '    code\n\nplain\n'
    path, texts, items = render_case('phase9-indented-blank-exit', initial, ['code', 'plain'])
    code_parent = parent_signature(items['code'])
    plain_parent = parent_signature(items['plain'])
    return {'indented-blank-unindented-exit-render': {
        'initial': initial,
        'sameImmediateParentForCodeAndPlain': code_parent is not None and code_parent == plain_parent,
        'codeParent': json.loads(code_parent) if code_parent else None,
        'plainParent': json.loads(plain_parent) if plain_parent else None,
        'sourceAfterOpen': finish_case(path),
    }}

def probe_paste_inside_continuation():
    initial = '    code\n\n    more\n'
    clip = 'x\n$$\ny'
    set_clipboard(clip)
    path = open_case('phase9-indented-blank-continuation-paste', initial)
    run_jxa(DISMISS_LICENSE_JXA, timeout=4)
    texts = wait_for_texts(['more'])
    more = exact_text(texts, 'more')
    x = more['pos'][0] + more['size'][0] + 2
    y = more['pos'][1] + more['size'][1] / 2
    click_point(x, y)
    activate_body(PASTE_SAVE, timeout=16)
    return {'indented-blank-continuation-paste': {
        'initial': initial,
        'clipboard': clip,
        'caret': {'method': 'accessibility-click-after-more-static-text', 'point': [x, y], 'node': more},
        'source': finish_case(path),
    }}

out = {'metadata': {
    'probe': 'phase9-indented-code-blank-line-continuation',
    'typoraVersion': '1.14.18 (build 7793)',
    'platform': 'macOS arm64',
    'notes': ['Accessibility parent geometry is used to determine whether rendered indented chunks share the same visual code block container.', 'Typora serializes a blank line inside an edited indented code block with four spaces; this is whitespace normalization evidence, not a requirement for clone byte-for-byte loading behavior.'],
}}
for probe in (probe_render_grouping, probe_exit_boundary, probe_paste_inside_continuation):
    try: out.update(probe())
    except Exception as error: out[f'{probe.__name__}-error'] = {'error': str(error)}
OUT.write_text(json.dumps(out, indent=2, ensure_ascii=False))
print(json.dumps(out, indent=2, ensure_ascii=False))
