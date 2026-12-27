// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A sender can offer several representations of one item. Check the types
/// and both names before choosing one, then check the actual staged bytes.
/// Never use a generic data or text fallback to smuggle in a blocked file.
enum ShareFilePolicy {
    static let images: Set<String> = [
        "image/jpeg", "image/png", "image/webp", "image/gif", "image/tiff", "image/bmp", "image/heic", "image/heif", "image/avif",
    ]
    static let audio: Set<String> = [
        "audio/ogg", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/amr", "audio/x-caf", "audio/wav",
        "audio/aac", "audio/opus", "audio/flac",
    ]
    static let documents: Set<String> = [
        "application/pdf", "text/rtf", "application/rtf", "text/calendar", "text/plain", "text/html",
        "text/csv", "text/markdown", "application/json", "message/rfc822", "text/vcard",
        "application/vnd.apple.pkpass", "application/vnd.apple.pkpasses",
        "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet",
        "application/vnd.oasis.opendocument.presentation",
    ]
    static let accepted = images.union(audio).union(documents)
    private static let excluded: Set<String> = [
        "3g2", "3gp", "avi", "flv", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "mts", "ogv", "webm", "wmv",
        "qt", "3gpp", "m2ts", "vob", "asf", "divx", "mxf", "hevc", "h264", "h265",
        "3fr", "arw", "cr2", "cr3", "crw", "dng", "erf", "iiq", "kdc", "mos", "mrw", "nef", "nrw", "orf", "pef",
        "bay", "cap", "dcr", "dcs", "drf", "eip", "fff", "gpr", "k25", "mdc", "mef", "ori", "ptx", "rwz",
        "raf", "raw", "rw2", "rwl", "sr2", "srf", "srw", "x3f", "zip", "tar", "gz", "rar", "7z",
    ]

    static func blocked(_ type: UTType) -> Bool {
        type.conforms(to: .movie) || type.conforms(to: .video) || type.conforms(to: .rawImage) || type == .zip
    }

    static func blockedName(_ name: String) -> Bool {
        let suffix = (name.trimmingCharacters(in: .whitespacesAndNewlines) as NSString).pathExtension.lowercased()
        // A TypeScript file can have the same suffix as a transport stream.
        // An explicit movie type is still rejected before considering the name.
        if suffix == "ts" { return false }
        return excluded.contains(suffix) || UTType(filenameExtension: suffix).map(blocked) == true
    }

    static func validate(_ file: URL, mime: String, name: String) throws {
        guard accepted.contains(mime), !blockedName(name), file.isFileURL else { throw ShareError.unsupported }
        let data = try Data(contentsOf: file, options: .alwaysMapped)
        guard !data.isEmpty, matches(data, mime: mime) else { throw ShareError.unsupported }
        if name.lowercased().hasSuffix(".ts"), mime != "text/plain" { throw ShareError.unsupported }
    }

    private static func matches(_ data: Data, mime: String) -> Bool {
        if images.contains(mime) {
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let identifier = CGImageSourceGetType(source) as String?, let type = UTType(identifier),
                  !blocked(type), let detected = type.preferredMIMEType, images.contains(detected) else { return false }
            let details = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
            return details != nil && details?[kCGImagePropertyDNGDictionary] == nil
        }
        if audio.contains(mime) { return matchesAudio(data, mime: mime) }
        switch mime {
        case "application/pdf": return data.starts(with: "%PDF-".utf8)
        case "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint":
            return data.starts(with: [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])
        case let kind where kind.hasPrefix("application/vnd."): return matchesPackage(data, mime: mime)
        default:
            return validText(data) && !data.starts(with: [0x50, 0x4B, 3, 4]) &&
                !data.starts(with: "%PDF-".utf8) && !data.starts(with: "OggS".utf8) &&
                !data.starts(with: [0x1A, 0x45, 0xDF, 0xA3]) && !data.starts(with: [0xFF, 0xD8])
        }
    }

    /// Permit a UTF-8 character to cross a block boundary without allocating
    /// a second full-size copy of a shared text file in the extension.
    private static func validText(_ data: Data) -> Bool {
        guard !data.contains(0), !data.starts(with: "MZ".utf8), !data.starts(with: [0x7F, 0x45, 0x4C, 0x46]),
              !data.dropFirst(4).starts(with: "ftyp".utf8),
              !(data.starts(with: "RIFF".utf8) && data.dropFirst(8).starts(with: "AVI ".utf8)) else { return false }
        var start = data.startIndex
        while start < data.endIndex {
            var end = min(start + 65536, data.endIndex)
            while end < data.endIndex, end > start, data[end] & 0xC0 == 0x80 {
                end -= 1
            }
            guard end > start, String(bytes: data[start ..< end], encoding: .utf8) != nil else { return false }
            start = end
        }
        return true
    }

    /// Check the package's own marker without inflating an untrusted archive.
    /// The gateway validates and extracts the document independently.
    private static func matchesPackage(_ data: Data, mime: String) -> Bool {
        guard data.starts(with: [0x50, 0x4B, 3, 4]),
              data.range(of: Data([0x50, 0x4B, 5, 6]), options: .backwards) != nil else { return false }
        if mime.contains("openxmlformats"), data.range(of: Data("[Content_Types].xml".utf8)) == nil { return false }
        let marker: String
        switch mime {
        case "application/vnd.apple.pkpass": marker = "pass.json"
        case "application/vnd.apple.pkpasses": marker = ".pkpass"
        case let value where value.hasPrefix("application/vnd.oasis."): marker = "content.xml"
        case let value where value.hasSuffix(".document"): marker = "word/document.xml"
        case let value where value.hasSuffix(".sheet"): marker = "xl/workbook.xml"
        case let value where value.hasSuffix(".presentation"): marker = "ppt/presentation.xml"
        default: return false
        }
        return data.range(of: Data(marker.utf8)) != nil
    }

    private static func matchesAudio(_ data: Data, mime: String) -> Bool {
        func has(_ token: String) -> Bool {
            data.range(of: Data(token.utf8)) != nil
        }
        switch mime {
        case "audio/ogg", "audio/opus":
            return data.starts(with: "OggS".utf8) && !has("theora") && (has("OpusHead") || has("vorbis") || has("FLAC"))
        case "audio/mp4", "audio/x-m4a":
            return data.dropFirst(4).starts(with: "ftyp".utf8) && has("soun") && !has("vide")
        case "audio/wav": return data.starts(with: "RIFF".utf8) && data.dropFirst(8).starts(with: "WAVE".utf8)
        case "audio/x-caf": return data.starts(with: "caff".utf8)
        case "audio/amr": return data.starts(with: "#!AMR".utf8)
        case "audio/flac": return data.starts(with: "fLaC".utf8)
        case "audio/mpeg", "audio/aac":
            return data.starts(with: "ID3".utf8) || (data.count >= 2 && data[0] == 0xFF && data[1] & 0xE0 == 0xE0)
        default: return false
        }
    }
}
