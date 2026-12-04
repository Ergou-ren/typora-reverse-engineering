import json,re,subprocess,sys,time
from pathlib import Path
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,run_osa,set_clipboard,close_case_windows

ROOT=Path('/Users/devin/repos/typora-reverse-engineering')
SWIFT=ROOT/'experiments/tis_input_source.swift'
BIN=Path('/tmp/typora-reverse-tis-input-source')
if not BIN.exists() or BIN.stat().st_mtime < SWIFT.stat().st_mtime:
 subprocess.run(['swiftc',str(SWIFT),'-o',str(BIN)],check=True,capture_output=True)

def select_source(source):
 subprocess.run([str(BIN),source],check=True,capture_output=True)
 time.sleep(0.2)

def select_pinyin(): select_source('com.apple.inputmethod.SCIM.ITABC')
def select_abc(): select_source('com.apple.keylayout.ABC')

def ax_static(window_name):
 r=run_osa(f'tell application "System Events" to tell process "Typora" to get entire contents of window "{window_name}"',timeout=6)
 return re.findall(r'static text (.*?) of text area',r.stdout)

def compose_nihao():
 select_pinyin()
 return 'keystroke "nihao"\ndelay 0.8\n'

def commit_candidate():
 return 'key code 49\ndelay 0.5\n'

def save():
 return 'keystroke "s" using command down\ndelay 0.5\n'

out={}
# Real Pinyin composition: the marked preedit remains visible as literal phonetic text before commit.
p=open_case('ime-composition','')
activate_body(compose_nihao(),timeout=12)
out['composition-preview']={'axStaticDuringComposition':ax_static(p.name)}
activate_body(commit_candidate()+save(),timeout=12)
out['composition-preview'].update({'source':finish_case(p)})

# Composition inside an already converted list item keeps that structure and commits normally.
p=open_case('ime-in-list','- ')
activate_body(compose_nihao(),timeout=12)
out['list-composition']={'axStaticDuringComposition':ax_static(p.name)}
activate_body(commit_candidate()+save(),timeout=12)
out['list-composition'].update({'source':finish_case(p)})

# Composition inside an existing ASCII autopair preserves the pair and lands inside it.
p=open_case('ime-in-autopair','[]')
select_pinyin()
activate_body('key code 123\ndelay 0.2\nkeystroke "nihao"\ndelay 0.8\n',timeout=12)
out['autopair-composition']={'axStaticDuringComposition':ax_static(p.name)}
activate_body(commit_candidate()+save(),timeout=12)
out['autopair-composition'].update({'source':finish_case(p)})

# Continue typing ASCII after committing: confirms the caret lands after the committed text.
p=open_case('ime-caret','')
activate_body(compose_nihao()+commit_candidate(),timeout=14)
select_abc()
activate_body('keystroke "x"\ndelay 0.25\n'+save(),timeout=10)
out['caret-after-commit']={'source':finish_case(p)}

# One undo after a committed composition should remove the whole committed unit.
p=open_case('ime-undo','')
activate_body(compose_nihao()+commit_candidate()+'keystroke "z" using command down\ndelay 0.5\n'+save(),timeout=18)
out['undo-after-commit']={'source':finish_case(p)}

# Chinese punctuation emitted by the input method: Typora does not auto-pair these forms.
punct={
 'fullwidth-left-paren':'key code 25 using shift down',
 'fullwidth-right-paren':'key code 29 using shift down',
 'black-lenticular-left':'key code 33',
 'black-lenticular-right':'key code 30',
 'corner-left':'key code 33 using shift down',
}
for name,key in punct.items():
 p=open_case('ime-punct-'+name,'')
 select_pinyin()
 activate_body(key+'\ndelay 0.6\n'+save(),timeout=14)
 out['punctuation-'+name]={'source':finish_case(p)}

select_abc()
close_case_windows()
open(ROOT/'evidence/ime-probes.json','w').write(json.dumps(out,indent=2,ensure_ascii=False))
print(json.dumps(out,indent=2,ensure_ascii=False))
