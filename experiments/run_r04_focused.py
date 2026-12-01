# Focused follow-up probes resolving confounds from the first R04 pass.
import json, subprocess, sys
from pathlib import Path
sys.path.insert(0,'/Users/devin/repos/typora-reverse-engineering/experiments')
from typora_harness import open_case,activate_body,finish_case

OUT=Path('/Users/devin/repos/typora-reverse-engineering/evidence')
SHOT=OUT/'r04-screenshots-focused'
SHOT.mkdir(parents=True,exist_ok=True)

def esc(s): return s.replace('\\','\\\\').replace('"','\\"')

def parse(seq):
    out=[]; i=0
    while i<len(seq):
        if seq[i]=='<':
            j=seq.index('>',i)+1; out.append(seq[i:j]); i=j
        else:
            out.append(seq[i]); i+=1
    return out

def typing_script(seq):
    parts=[]
    for tok in parse(seq):
        if tok=='<enter>': parts.append('key code 36\n delay 0.35')
        elif tok=='<keyspace>': parts.append('key code 49\n delay 0.20')
        elif tok=='<escape>': parts.append('key code 53\n delay 0.15')
        elif tok.startswith('<pause'): parts.append('delay '+tok[6:-1])
        else: parts.append(f'keystroke "{esc(tok)}"\n delay 0.16')
    return '\n'.join(parts)+'\n delay 1.0\n'

CASES={
 'heading-normal':('', '# alpha'),
 'heading-pause':('', '# <pause1.4>alpha'),
 'heading-keyspace':('', '#<keyspace>alpha'),
 'heading-enter':('', '# alpha<enter>'),
 'heading-second-para':('intro\n\n', '# alpha'),
 'ordered-validword':('', '1. alpha'),
 'quote-validword':('', '> alpha'),
 'task-validword':('', '- [ ] alpha'),
 'hr-after-paragraph':('intro\n\n', '---<enter>'),
 'strike-slow':('', '~~strike~~ z'),
 'math-simple':('', '$x$ z'),
 'math-caret':('', '$x^2$ z'),
 'image-inline':('', '![alt](img.png) z'),
 'autopair-bracket':('', '['),
 'autopair-paren':('', '('),
 'autopair-star':('', '*'),
 'autopair-dollar':('', '$'),
 'autopair-backtick':('', '`'),
}

def probe(name,initial,seq):
    p=open_case('r04f-'+name,initial)
    activate_body(typing_script(seq),timeout=max(15,10+len(seq)//3))
    shot=SHOT/(name+'.png')
    subprocess.run(['screencapture','-x',str(shot)],check=False)
    activate_body('key code 53\n delay 0.15\n keystroke "s" using command down\n delay 0.55\n',timeout=8)
    final=finish_case(p)
    return {'initial':initial,'input':seq,'saved':final,'screenshot':str(shot)}

results={}
for name,(initial,seq) in CASES.items():
    try:
        results[name]=probe(name,initial,seq)
        print(name,repr(results[name]['saved']))
    except Exception as e:
        results[name]={'initial':initial,'input':seq,'error':repr(e)}
        print(name,'ERROR',repr(e))
(OUT/'r04-focused-results.json').write_text(json.dumps(results,indent=2,ensure_ascii=False))
print('WROTE',OUT/'r04-focused-results.json')
