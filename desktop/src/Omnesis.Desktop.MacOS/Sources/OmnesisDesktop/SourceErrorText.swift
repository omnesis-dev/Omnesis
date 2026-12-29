// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a device reports when a file, the library or the network stopped it, in words its owner can
/// use. The Linux and Windows apps say the same (`packages/desktop-ui/src/screens/sources/health.ts`).
enum DesktopSourceErrorText {
    /// The report in the owner's words, or nothing when it is none of these.
    static func plain(_ text: String) -> String? {
        refusal(text) ?? fileError(text)
    }

    /// Whether the whole report only says that a computer had no connection.
    static func isOffline(_ text: String) -> Bool {
        let offline = #"(?:^|: )(?:fetch failed|getaddrinfo (?:ENOTFOUND|EAI_AGAIN)(?: \S+)?|connect E(?:NET|HOST)UNREACH(?: \S+)*)$"#
        return text.range(of: offline, options: .regularExpression) != nil
    }

    /// The gateway ends every failure it knows nothing about with this. The card already says that
    /// Omnesis goes on trying; a step is something to do.
    static func isStep(_ step: String) -> Bool {
        step.range(of: #"^It is retried on the next sync\.?$"#, options: [.regularExpression, .caseInsensitive]) == nil
    }

    /// What the library answered a device that was handing over items, without the envelope around it.
    private static func refusal(_ text: String) -> String? {
        guard let match = groups(#"^Gateway error (\d{3}): ([\s\S]*)$"#, in: text) else { return nil }
        if match[1] == "507" {
            return "There isn’t enough free space for new items. Collection continues by itself once there is room."
        }
        if let body = match[2], let reason = groups(#""error"\s*:\s*("(?:[^"\\]|\\.)*")"#, in: body)?[1],
           let said = try? JSONDecoder().decode(String.self, from: Data(reason.utf8)), DesktopFailureNotice.isPlain(said) {
            return said
        }
        return "Your library couldn’t take in the new items."
    }

    private static func fileError(_ text: String) -> String? {
        guard let match = groups(#"(?:^|: )(E[A-Z]+): [^:]+?, [a-z]+(?: '([^']*)'(?: -> '[^']*')?)?$"#, in: text),
              let whole = match[0], let code = match[1], let reason = fileReasons[code] else { return nil }
        let subject = text.dropLast(whole.count).trimmingCharacters(in: .whitespacesAndNewlines)
        if !subject.isEmpty { return "\(subject): \(reason)" }
        if let path = match[2] { return "Omnesis can’t read \(path): \(reason)" }
        return "Omnesis can’t read a file or folder: \(reason)"
    }

    private static let fileReasons = [
        "ENOENT": "it isn’t there any more. It may have been moved, or its disk disconnected.",
        "ENOTDIR": "it isn’t a folder.",
        "EACCES": "its permissions don’t allow it.",
        "EPERM": "its permissions don’t allow it.",
        "EIO": "its disk doesn’t answer.",
        "ENOTCONN": "its disk doesn’t answer.",
        "EHOSTDOWN": "its disk doesn’t answer.",
        "ESTALE": "its disk doesn’t answer.",
        "EBUSY": "another program is using it.",
        "EMFILE": "too many files are open on its computer.",
        "ENOSPC": "its computer has no space left.",
    ]

    /// The first match of `pattern` and its groups; a group that took no part is nil.
    private static func groups(_ pattern: String, in text: String) -> [String?]? {
        guard let expression = try? NSRegularExpression(pattern: pattern),
              let match = expression.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (0 ..< match.numberOfRanges).map { index in
            Range(match.range(at: index), in: text).map { String(text[$0]) }
        }
    }
}
