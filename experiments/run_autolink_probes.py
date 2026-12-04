import json,subprocess,sys
sys.path.insert(0,'/Users/devin/.local/typora-analysis')
from typora_harness import open_case,activate_body,close_case_windows,set_clipboard
COPY='key code 125 using command down\ndelay .15\nkeystroke "a" using command down\ndelay .15\ntell process "Typora"\nclick menu item "Copy as HTML Code" of menu 1 of menu bar item "Edit" of menu bar 1\nend tell\ndelay .45\n'
SETS={
'autolink-probes.json':{
 'bare':'https://example.com/a?b=1&c=2','www':'www.example.com','ftp':'ftp://example.com/a','email':'a@example.com','angle':'<https://example.com/a>','angleemail':'<a@example.com>','period':'https://example.com.','comma':'https://example.com,','question':'https://example.com?','paren':'(https://example.com)','bracket':'[https://example.com]','mid':'xhttps://example.com','underscore':'https://example.com/a_b','unicode':'https://example.com/你好','tilde':'https://example.com/~a','unclosedparen':'https://example.com/a(b','balancedparen':'https://example.com/a(b)','exclaim':'https://example.com!'},
'autolink-boundary-probes.json':{
 'xwww':'xwww.example.com','upper':'HTTPS://EXAMPLE.COM/A','short':'https://a','emailnodot':'a@example','xemail':'xa@example.com','wwwpath':'www.example.com/a?x=1'},
'autolink-more-probes.json':{
 'wwwshort':'www.x','wwwnodot':'wwwexample','wwwbare':'www','httpprefix':'https://','httphoststart':'https://e','emailprefix':'a@','emailhost':'a@e','emailshorttld':'a@e.c','quote':"https://example.com'",'doublequote':'https://example.com"','brace':'{https://example.com}','cjkperiod':'https://example.com。','wwwpunct':'www.example.com.','emailpunct':'a@example.com.'},
'autolink-extra-probes.json':{
 'emailslash':'a@example.com/x','wwwexample':'www.example','upperwww':'WWW.EXAMPLE.COM','emailquery':'a@example.com?x=1'},
}
for filename,cases in SETS.items():
 out={}
 for name,text in cases.items():
  set_clipboard('S')
  open_case('auto-repro-'+name,text)
  activate_body(COPY,timeout=12)
  out[name]={'source':text,'html':subprocess.run(['pbpaste'],capture_output=True,text=True).stdout}
  close_case_windows()
 open('/Users/devin/repos/typora-reverse-engineering/evidence/'+filename,'w').write(json.dumps(out,indent=2,ensure_ascii=False))
 print(filename,len(out))
