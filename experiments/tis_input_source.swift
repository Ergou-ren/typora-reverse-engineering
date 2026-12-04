import Carbon

func findInputSource(_ target: String) -> TISInputSource? {
  let filter = [kTISPropertyInputSourceID: target] as CFDictionary
  return (TISCreateInputSourceList(filter, true)?.takeRetainedValue() as? [TISInputSource])?.first
}

let target = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "com.apple.inputmethod.SCIM.ITABC"
if target == "com.apple.inputmethod.SCIM.ITABC", let parent = findInputSource("com.apple.inputmethod.SCIM") {
  TISEnableInputSource(parent)
}
guard let source = findInputSource(target) else {
  print("missing \(target)")
  exit(1)
}
let enableStatus = TISEnableInputSource(source)
let selectStatus = TISSelectInputSource(source)
print("enable \(enableStatus) select \(selectStatus)")
