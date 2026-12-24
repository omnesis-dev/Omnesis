// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AudioToolbox
import Foundation

/// Device-only hints. The manifest includes the selected file, never this
/// preview or the local path. Inspect only bounded, inert text and audio.
struct SharePreviewDetails: Sendable, Equatable {
    var size: Int?
    var duration: Int?
    var summary: String?
    var privateContent = false

    static func read(_ file: URL, mime: String, size: Int) -> Self {
        var details = Self(size: size)
        if mime.hasPrefix("audio/") { details.duration = audioDuration(file) }
        guard mime.hasPrefix("text/") || mime == "application/json",
              let handle = try? FileHandle(forReadingFrom: file) else { return details }
        defer { try? handle.close() }
        guard let prefix = try? handle.read(upToCount: 8192),
              let content = String(data: prefix, encoding: .utf8) else { return details }
        details.privateContent = sensitive(content)
        guard !details.privateContent else { return details }
        let lines = content.split(whereSeparator: \.isNewline)
        if mime == "text/csv", let first = lines.first {
            details.summary = String(first.prefix(160))
        } else if mime == "text/calendar" {
            details.summary = lines.compactMap { line -> String? in
                let parts = line.split(separator: ":", maxSplits: 1)
                guard parts.count == 2, let key = parts.first?.split(separator: ";").first,
                      ["SUMMARY", "DTSTART", "LOCATION"].contains(key.uppercased()) else { return nil }
                return String(parts[1].prefix(100))
            }
            .prefix(3)
            .joined(separator: "\n")
        }
        return details
    }

    static func sensitive(_ content: String) -> Bool {
        let pattern = #"(?i)(?:password|token|secret|signature|access[_-]?key|api[_-]?key|auth|code)\s*[:=]|PRIVATE KEY|/reset[-/]"#
        return content.range(of: pattern, options: .regularExpression) != nil
    }

    private static func audioDuration(_ file: URL) -> Int? {
        guard file.isFileURL else { return nil }
        var pointer: AudioFileID?
        guard AudioFileOpenURL(file as CFURL, .readPermission, 0, &pointer) == noErr, let pointer else { return nil }
        defer { AudioFileClose(pointer) }
        var seconds = 0.0
        var length = UInt32(MemoryLayout<Double>.size)
        guard AudioFileGetProperty(pointer, kAudioFilePropertyEstimatedDuration, &length, &seconds) == noErr,
              seconds.isFinite, seconds > 0, seconds < Double(Int.max) else { return nil }
        return Int(seconds.rounded())
    }

    static func marker(_ seconds: Int) -> String {
        String(format: "%ld:%02ld", seconds / 60, seconds % 60)
    }

    static func startTime(_ value: String) -> Int? {
        guard let link = URLComponents(string: value) else { return nil }
        let query = link.queryItems?.first(where: { ["t", "start"].contains($0.name) })?.value
        let fragment = link.fragment.flatMap { $0.hasPrefix("t=") ? String($0.dropFirst(2)) : nil }
        guard let raw = query ?? fragment, raw.count <= 12 else { return nil }
        if let seconds = Int(raw), (0 ... 604_800).contains(seconds) { return seconds }
        var total = 0
        var digits = ""
        for character in raw.lowercased() {
            if character.isNumber {
                digits.append(character)
            } else {
                guard let number = Int(digits), number <= 604_800,
                      let unit = ["h": 3600, "m": 60, "s": 1][String(character)] else { return nil }
                total += number * unit
                digits = ""
            }
        }
        return !raw.isEmpty && digits.isEmpty && total <= 604_800 ? total : nil
    }
}
