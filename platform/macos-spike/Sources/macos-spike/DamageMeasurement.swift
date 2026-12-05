import Foundation

struct VisualDamage: Equatable {
    let start: Int
    let beforeEnd: Int
    let afterEnd: Int
}

func measureVisualDamage(before: String, after: String) -> VisualDamage? {
    guard before != after else { return nil }
    let oldBytes = Array(before.utf8)
    let newBytes = Array(after.utf8)
    var prefix = 0
    while prefix < min(oldBytes.count, newBytes.count) && oldBytes[prefix] == newBytes[prefix] {
        prefix += 1
    }
    var suffix = 0
    while suffix < min(oldBytes.count - prefix, newBytes.count - prefix)
        && oldBytes[oldBytes.count - 1 - suffix] == newBytes[newBytes.count - 1 - suffix]
    {
        suffix += 1
    }
    return VisualDamage(
        start: prefix,
        beforeEnd: oldBytes.count - suffix,
        afterEnd: newBytes.count - suffix
    )
}


func utf8Slice(_ string: String, start: Int, end: Int) throws -> String {
    let bytes = Array(string.utf8)
    guard start >= 0, end >= start, end <= bytes.count else {
        throw OffsetConversionError.invalidUTF8Offset
    }
    guard String(bytes: bytes[start..<end], encoding: .utf8) != nil else {
        throw OffsetConversionError.invalidUTF8Offset
    }
    return String(decoding: bytes[start..<end], as: UTF8.self)
}
