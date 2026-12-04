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
