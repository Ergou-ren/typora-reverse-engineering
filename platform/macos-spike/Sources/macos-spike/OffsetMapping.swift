import Foundation

enum OffsetConversionError: Error {
    case invalidUTF16Offset
    case invalidUTF8Offset
}

func utf8Offset(forUTF16Offset utf16Offset: Int, in string: String) throws -> Int {
    guard utf16Offset >= 0 && utf16Offset <= string.utf16.count else {
        throw OffsetConversionError.invalidUTF16Offset
    }
    let index = string.utf16.index(string.utf16.startIndex, offsetBy: utf16Offset)
    return string.utf8.distance(from: string.utf8.startIndex, to: index)
}

func utf16Offset(forUTF8Offset utf8Offset: Int, in string: String) throws -> Int {
    guard utf8Offset >= 0 && utf8Offset <= string.utf8.count else {
        throw OffsetConversionError.invalidUTF8Offset
    }
    let index = string.utf8.index(string.utf8.startIndex, offsetBy: utf8Offset)
    return string.utf16.distance(from: string.utf16.startIndex, to: index)
}

func utf16Range(forUTF8Range start: Int, end: Int, in string: String) throws -> NSRange {
    let location = try utf16Offset(forUTF8Offset: start, in: string)
    let endLocation = try utf16Offset(forUTF8Offset: end, in: string)
    return NSRange(location: location, length: endLocation - location)
}
