import json,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,finish_case,set_clipboard
END='key code 125 using command down\ndelay .2\n';UP='key code 126\ndelay .2\n';SHIFTTAB='key code 48 using shift down\ndelay .2\n';PASTE='keystroke "v" using command down\ndelay .8\n';SAVE='keystroke "s" using command down\ndelay .5\n'
MD='# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n| a | b |\n| - | - |\n| c | d |\n\n```js\ncode\n```\n'
TABLE='| a | b |\n| - | - |\n| c | d |'
SETS={
'markdown-paste-context-probes.json':[
 ('code-large','```js\nabc\n```\n',MD,END+UP),('table-plain-multiline',TABLE,'one\ntwo',END),('table-plain-single',TABLE,'one **bold**',END),('list-large-plain','- item','plain **bold**\n\n- one\n- two',END),('list-heading-only','- item','# Title',END),('list-single-inline','- item','plain **bold**',END),('quote-large-plain','> item','plain **bold**\n\n- one\n- two',END),('quote-heading-only','> item','# Title',END),('paragraph-single-inline','abc','plain **bold** [x](u)',END)],
'markdown-paste-focused-probes.json':[
 ('list-heading-blank','- item','# Title\n\npara',END),('list-heading-noblank','- item','# Title\npara',END),('list-plain-blocks','- item','plain\n\npara',END),('list-leading-blank','- item','\n# Title',END),('table-heading-line',TABLE,'# Title\npara',END),('table-inline-lines',TABLE,'**bold**\ntext',END),('table-plain-blank',TABLE,'one\n\ntwo',END),('table-list-lines',TABLE,'- one\n- two',END),('table-trailing-newline',TABLE,'one\ntwo\n',END),('list-caret','- item','plain **bold**\n\n- one\n- two',END),('quote-caret','> item','plain **bold**\n\n- one\n- two',END)],
'markdown-paste-table-probes.json':[
 ('table-heading-blank',TABLE,'# Title\n\npara',END),('table-through-list',TABLE,'# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n- one\n- two',END),('table-through-quote',TABLE,'# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n> quote',END),('table-no-table-no-code',TABLE,'# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n',END),('table-with-table',TABLE,'# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n| a | b |\n| - | - |\n| c | d |',END),('table-with-code',TABLE,'# Title\n\npara **bold** [x](u)\n\n- one\n- two\n\n> quote\n\n```js\ncode\n```\n',END),('table-full',TABLE,MD,END)],
'markdown-paste-table-list-extra-probes.json':[
 ('pure-table',TABLE,'| x | y |\n| - | - |\n| u | v |',END),('table-no-leading',TABLE,'x | y\n- | -\nu | v',END),('ordered-plain','1. item','plain\n\npara',END),('ordered-list','1. item','plain\n\n- one\n- two',END)],
'markdown-paste-list-fragment-probes.json':[
 ('list-list','- item','- one\n- two',END),('quote-list','> item','- one\n- two',END),('paragraph-list','abc','- one\n- two',END)],
'markdown-paste-list-kind-probes.json':[
 ('task','- [ ] item','plain\n\npara',END),('ordered','1. item','plain\n\npara',END)],
'markdown-paste-table-row-probes.json':[
 ('two-rows','| a | b |\n| - | - |\n| c | d |\n| e | f |','| x | y |\n| - | - |\n| u | v |',END+SHIFTTAB),('wide-two-rows','| a | b | z |\n| - | - | - |\n| c | d | e |\n| f | g | h |','| x | y |\n| - | - |\n| u | v |',END+SHIFTTAB)],
'markdown-paste-table-position-probes.json':[
 ('first-cell',TABLE,'| x | y |\n| - | - |\n| u | v |',END+SHIFTTAB),('empty-cell','| a | b |\n| - | - |\n| c |  |','| x | y |\n| - | - |\n| u | v |',END)],
}
for filename,cases in SETS.items():
 out={}
 for name,initial,clip,nav in cases:
  set_clipboard(clip)
  p=open_case('paste-repro-'+name,initial)
  suffix='keystroke "X"\ndelay .3\n' if name.endswith('-caret') else ''
  activate_body(nav+PASTE+suffix+SAVE,timeout=12)
  out[name]={'initial':initial,'clipboard':clip,'source':finish_case(p)}
 open('/Users/devin/repos/typora-reverse-engineering/evidence/'+filename,'w').write(json.dumps(out,indent=2,ensure_ascii=False))
 print(filename,len(out))
