import ApplicationServices
import Foundation
let pid=pid_t(CommandLine.arguments[1])!
let app=AXUIElementCreateApplication(pid)
func attr(_ e:AXUIElement,_ n:String)->AnyObject?{var v:AnyObject?;AXUIElementCopyAttributeValue(e,n as CFString,&v);return v}
func find(_ e:AXUIElement)->AXUIElement?{
 if (attr(e,"AXRole") as? String)=="AXTextArea" {return e}
 if let arr=attr(e,"AXChildren") as? [AXUIElement]{for c in arr{if let f=find(c){return f}}}
 return nil
}
guard let ta=find(app) else{print("error=no-textarea");exit(1)}
print("role=\(attr(ta,"AXRole") as? String ?? "?")")
print("chars=\(String(describing:attr(ta,"AXNumberOfCharacters")))")
var r=CFRange(location:31,length:4)
let rv=AXValueCreate(.cfRange,&r)!
print("setrange=\(AXUIElementSetAttributeValue(ta,"AXSelectedTextRange" as CFString,rv).rawValue)")
print("selrange=\(String(describing:attr(ta,"AXSelectedTextRange")))")
print("seltext-before=\(attr(ta,"AXSelectedText") as? String ?? "")")
print("settext=\(AXUIElementSetAttributeValue(ta,"AXSelectedText" as CFString,"A" as CFString).rawValue)")
print("seltext-after=\(attr(ta,"AXSelectedText") as? String ?? "")")
print("value-after=\((attr(ta,"AXValue") as? String) ?? "")")
print("chars-after=\(String(describing:attr(ta,"AXNumberOfCharacters")))")
