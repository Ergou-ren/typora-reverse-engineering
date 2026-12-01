# Controlled keyboard-input probes for Typora hybrid-mode input transformations.
# Do not paste the syntax sequences: paste does not necessarily exercise input-time conversion.
import json, subprocess, sys, time
from pathlib import Path
sys.path.insert(0,'/Users/devin/repos/typora-reverse-engineering/experiments')
from typora_harness import open_case,activate_body,finish_case

OUT=Path('/Users/devin/repos/typora-reverse-engineering/evidence')
SHOT=OUT/'r04-screenshots'
SHOT.mkdir(parents=True,exist_ok=True)

CASES={
 'block-h1':'# abc',
 'block-h2':'## abc',
 'block-h6':'###### abc',
 'block-h7':'####### abc',
 'block-ul-dash':'- abc',
 'block-ul-star':'* abc',
 'block-ul-plus':'+ abc',
 'block-ol':'1. abc',
 'block-quote':'> abc',
 'block-hr':'---\n',
 'block-codefence':'```\nabc',
 'block-math':'$$\nx^2',
 'block-taskdash':'- [ ] abc',
 'literal-taskbracket':'[ ] abc',
 'inline-bold':'**bold** z',
 'inline-italic':'*italic* z',
 'inline-code':'`code` z',
 'inline-link':'[link](https://example.com) z',
 'inline-strike':'~~strike~~ z',
 'inline-highlight':'==highlight== z',
 'inline-math':'$x^2$ z',
 'inline-subscript':'H~2~O z',
 'inline-superscript':'X^2^ z',
}

def esc(s):
    return s.replace('\\','\\\\').replace('"','\\"')

def typing_script(seq):
    parts=[]
    for ch in seq:
        if ch=='\n':
            parts.append('key code 36\n delay 0.22')
        else:
            parts.append(f'keystroke "{esc(ch)}"\n delay 0.09')
    return '\n'.join(parts)+'\n delay 0.95\n'

def probe(name,seq):
    p=open_case('r04-'+name,'')
    body=typing_script(seq)
    activate_body(body,timeout=max(12,8+len(seq)//3))
    shot=SHOT/(name+'.png')
    subprocess.run(['screencapture','-x',str(shot)],check=False)
    activate_body('keystroke "s" using command down\n delay 0.45\n',timeout=5)
    final=finish_case(p)
    return {'input':seq,'saved':final,'screenshot':str(shot)}

results={}
for name,seq in CASES.items():
    try:
        results[name]=probe(name,seq)
        print(name,repr(results[name]['saved']))
    except Exception as e:
        results[name]={'input':seq,'error':repr(e)}
        print(name,'ERROR',repr(e))
(OUT/'r04-input-transform-results.json').write_text(json.dumps(results,indent=2,ensure_ascii=False))
print('WROTE',OUT/'r04-input-transform-results.json')
