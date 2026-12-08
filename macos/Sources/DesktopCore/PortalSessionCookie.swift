// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The owner session the library opens at sign-in (`POST /portal/api/login`): the session cookie
/// and the synchronizer token that must accompany every change made with it. The library reserves
/// some changes, such as writing a privacy policy, for this session rather than for an app's token.
public struct DesktopPortalSession: Equatable, Sendable {
    /// `name=value`, as the `Cookie` header carries it.
    public let cookie: String
    public let csrfToken: String

    public init(cookie: String, csrfToken: String) {
        self.cookie = cookie
        self.csrfToken = csrfToken
    }

    /// The session from a sign-in response's `Set-Cookie` header and its `csrfToken`, or nil when
    /// either is missing or the cookie is being cleared.
    public static func from(setCookie: String?, csrfToken: String?) -> DesktopPortalSession? {
        guard let setCookie, let csrfToken, !csrfToken.isEmpty else { return nil }
        guard let pair = setCookie.split(separator: ";", maxSplits: 1).first?.trimmingCharacters(in: .whitespaces),
              let equals = pair.firstIndex(of: "=") else { return nil }
        let name = pair[..<equals].trimmingCharacters(in: .whitespaces)
        let value = pair[pair.index(after: equals)...].trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty, !value.isEmpty,
              name.unicodeScalars.allSatisfy({ $0.isASCII && $0.value > 32 && $0 != "," }),
              value.unicodeScalars.allSatisfy({ $0.isASCII && $0.value > 32 && $0 != "," && $0 != "\"" }) else { return nil }
        return DesktopPortalSession(cookie: "\(name)=\(value)", csrfToken: csrfToken)
    }
}
