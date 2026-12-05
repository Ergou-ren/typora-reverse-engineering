import ApplicationServices
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
let app = AXUIElementCreateApplication(pid)
func attr(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    AXUIElementCopyAttributeValue(element,name as CFString,&value)
    return value
}
func errorText(_ error: AXError) -> String { "\(error.rawValue)(\(error))" }
func findTextArea(_ element: AXUIElement) -> AXUIElement? {
    if (attr(element,"AXRole") as? String) == "AXTextArea" { return element }
    if let children = attr(element,"AXChildren") as? [AXUIElement] {
        for child in children {
            if let found = findTextArea(child) { return found }
        }
    }
    return nil
}
func setRange(_ textArea: AXUIElement, _ location: Int, _ length: Int, _ label: String) {
    var range = CFRange(location:location,length:length)
    let value = AXValueCreate(.cfRange,&range)!
    let error = AXUIElementSetAttributeValue(textArea,"AXSelectedTextRange" as CFString,value)
    print("external-\(label)-setrange-error=\(errorText(error))")
    print("external-\(label)-selrange=\(String(describing:attr(textArea,"AXSelectedTextRange")))")
    print("external-\(label)-seltext=\((attr(textArea,"AXSelectedText") as? String) ?? "")")
}
guard let textArea = findTextArea(app) else {
    print("external-error=no-textarea")
    exit(1)
}
print("external-role=\(attr(textArea,"AXRole") as? String ?? "?")")
print("external-chars=\(String(describing:attr(textArea,"AXNumberOfCharacters")))")
print("external-value-length=\(((attr(textArea,"AXValue") as? String) ?? "").utf16.count)")

setRange(textArea,30,3,"crosshidden")
let crossError = AXUIElementSetAttributeValue(textArea,"AXSelectedText" as CFString,"X" as CFString)
print("external-crosshidden-settext-error=\(errorText(crossError))")
print("external-crosshidden-value-length=\(((attr(textArea,"AXValue") as? String) ?? "").utf16.count)")
print("external-crosshidden-value-has-bold=\(((attr(textArea,"AXValue") as? String) ?? "").contains("bold"))")

setRange(textArea,999,2,"invalid")
print("external-invalid-final-selrange=\(String(describing:attr(textArea,"AXSelectedTextRange")))")
print("external-invalid-final-value-length=\(((attr(textArea,"AXValue") as? String) ?? "").utf16.count)")
