// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Which addresses the app hands to the system.
public enum ItemAddress {
    /// Schemes that open no item, or run or read something on this Mac instead.
    private static let blocked: Set<String> = [
        "about", "applescript", "blob", "data", "file", "javascript", "ldap", "smb", "vbscript",
    ]

    /// The address a source gave for one of its items: a site, a mail address, or the item in its own application.
    public static func original(_ value: String?) -> URL? {
        guard let value, !value.isEmpty,
              value.unicodeScalars.allSatisfy({ $0.value > 0x20 && $0.value != 0x7F }),
              let url = URL(string: value), let scheme = url.scheme?.lowercased(),
              scheme.first?.isLetter == true, !blocked.contains(scheme),
              url.host != nil || !url.path.isEmpty || url.query != nil || url.absoluteString.count > scheme.count + 1,
              url.user == nil, url.password == nil
        else { return nil }
        return url
    }

    /// Whether a link in the text of an item may be followed. Anyone may have written it, so it never opens another
    /// application than the browser, mail or the phone.
    public static func isFollowed(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "http", "https": url.host != nil && url.user == nil && url.password == nil
        case "mailto", "tel": original(url.absoluteString) != nil
        default: false
        }
    }
}
