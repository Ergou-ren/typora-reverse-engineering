import Foundation

enum OffsetConversionError: Error {
    case invalidUTF16Offset
    case invalidUTF8Offset
    case insideGraphemeCluster
}

func utf8Offset(forUTF16Offset utf16Offset: Int, in string: String) throws -> Int {
    guard utf16Offset >= 0 && utf16Offset <= string.utf16.count else {
        throw OffsetConversionError.invalidUTF16Offset
    }
    var utf16Location = 0
    var utf8Location = 0
    if utf16Offset == 0 { return 0 }
    for character in string {
        let part = String(character)
        let utf16Width = part.utf16.count
        let utf8Width = part.utf8.count
        if utf16Offset < utf16Location + utf16Width {
            throw OffsetConversionError.insideGraphemeCluster
        }
        utf16Location += utf16Width
        utf8Location += utf8Width
        if utf16Offset == utf16Location { return utf8Location }
    }
    throw OffsetConversionError.invalidUTF16Offset
}

func utf16Offset(forUTF8Offset utf8Offset: Int, in string: String) throws -> Int {
    guard utf8Offset >= 0 && utf8Offset <= string.utf8.count else {
        throw OffsetConversionError.invalidUTF8Offset
    }
    var utf16Location = 0
    var utf8Location = 0
    if utf8Offset == 0 { return 0 }
    for character in string {
        let part = String(character)
        let utf16Width = part.utf16.count
        let utf8Width = part.utf8.count
        if utf8Offset < utf8Location + utf8Width {
            throw OffsetConversionError.insideGraphemeCluster
        }
        utf8Location += utf8Width
        utf16Location += utf16Width
        if utf8Offset == utf8Location { return utf16Location }
    }
    throw OffsetConversionError.invalidUTF8Offset
}

func utf16Range(forUTF8Range start: Int, end: Int, in string: String) throws -> NSRange {
    let location = try utf16Offset(forUTF8Offset: start, in: string)
    let endLocation = try utf16Offset(forUTF8Offset: end, in: string)
    return NSRange(location: location, length: endLocation - location)
}
