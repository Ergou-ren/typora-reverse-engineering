# One configurable input-transformation pass. Usage: run_r04_settings_pass.py LABEL
import json, subprocess, sys
from pathlib import Path
sys.path.insert(0,'/Users/devin/repos/typora-reverse-engineering/experiments')
from typora_harness import open_case,activate_body,finish_case
label=sys.argv[1] if len(sys.argv)>1 else 'settings'
OUT=Path('/Users/devin/repos/typora-reverse-engineering/evidence')
SHOT=OUT/('r04-screenshots-'+label)
SHOT.mkdir(parents=True,exist_ok=True)

def esc(s): return s.replace('\\','\\\\').replace('"','\\"')
def parse(seq):
 out=[];i=0
 while i<len(seq):
  if seq[i]=='<':
   j=seq.index('>',i)+1;out.append(seq[i:j]);i=j
  else: out.append(seq[i]);i+=1
 return out
def typing_script(seq):
 parts=[]
 for tok in parse(seq):
  if tok=='<enter>': parts.append('key code 36\n delay 0.35')
  elif tok=='<keyspace>': parts.append('key code 49\n delay 0.2')
  elif tok.startswith('<pause'): parts.append('delay '+tok[6:-1])
  else: parts.append(f'keystroke "{esc(tok)}"\n delay 0.15')
 return '\n'.join(parts)+'\n delay 1.1\n'
CASES={
 'setext-h1':('title', '<enter>===<enter>'),
 'setext-h2':('title', '<enter>---<enter>'),
 'hr-at-document-start':('', '---<enter>'),
 'table-pipes':('', '| A | B |<enter>| - | - |<enter>| x | y |'),
 'table-no-leading-pipes':('', 'A | B<enter>- | -<enter>x | y'),
 'autolink':('', 'https://example.com z'),
 'emoji':('', ':smile: z'),
 'footnote-def':('', '[^1]: note<enter>'),
 'reference-def':('', '[id]: https://example.com<enter>'),
 'inline-footnote-ref':('', 'text[^1] z'),
 'escaped-emphasis':('', '\\*notitalic\\* z'),
 'inline-bold-underscore':('', '__bold__ z'),
 'inline-italic-underscore':('', '_italic_ z'),
 'inline-nested-emphasis':('', '**bold *italic*** z'),
}
def probe(name,initial,seq):
 p=open_case('r04'+label+'-'+name,initial)
 activate_body(typing_script(seq),timeout=max(15,10+len(seq)//3))
 shot=SHOT/(name+'.png');subprocess.run(['screencapture','-x',str(shot)],check=False)
 activate_body('key code 53\n delay 0.15\n keystroke "s" using command down\n delay 0.6\n',timeout=10)
 final=finish_case(p)
 return {'initial':initial,'input':seq,'saved':final,'screenshot':str(shot)}
results={}
for name,(initial,seq) in CASES.items():
 try:
  results[name]=probe(name,initial,seq);print(name,repr(results[name]['saved']))
 except Exception as e:
  results[name]={'initial':initial,'input':seq,'error':repr(e)};print(name,'ERROR',repr(e))
(OUT/('r04-'+label+'-results.json')).write_text(json.dumps(results,indent=2,ensure_ascii=False))
print('WROTE',OUT/('r04-'+label+'-results.json'))
