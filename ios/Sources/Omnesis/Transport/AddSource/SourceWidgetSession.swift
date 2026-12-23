// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Each wire shape sits inside the one thing that reads it.
// swiftlint:disable nesting

/// What a provider's own sign-in window is opened with, and what may come
/// back from it. The window shows one page of the paired gateway, which loads
/// the provider's script into a frame of its own.
struct SourceWidgetSession: Equatable {
    static let messageLimit = 98304
    static let tokenLimit = 16384
    static let metadataLimit = 65536

    enum Report: Equatable {
        case result(token: String, metadata: JSONValue)
        case left
        case failed
    }

    let page: URL
    let nonce: String
    /// The call that starts the provider's window once the page has loaded.
    let script: String
    let frames: [String]

    /// Nil when what the provider sent cannot be opened safely.
    init?(
        gateway: URL,
        widget: SignInStep.Widget,
        origins: SourceOffer.WidgetOrigins,
        nonce: String = Self.makeNonce()
    ) {
        struct Start: Encodable {
            struct Origins: Encodable { let script, frame, connect: [String] }
            let nonce: String
            let kind: String
            let payload: [String: String]
            let origins: Origins
        }
        let start = Start(
            nonce: nonce,
            kind: widget.kind,
            payload: widget.payload,
            origins: .init(script: origins.script, frame: origins.frame, connect: origins.connect)
        )
        guard let page = URL(string: "/portal/native-widget.html", relativeTo: gateway)?.absoluteURL,
              page.scheme == "https",
              let data = try? JSONEncoder().encode(start), data.count <= 262_144,
              let json = String(data: data, encoding: .utf8) else { return nil }
        self.page = page
        self.nonce = nonce
        script = "void window.omnesisWidgetHost.start(\(json))"
        frames = origins.frame
    }

    static func makeNonce() -> String {
        (0 ..< 32).map { _ in String(format: "%02x", UInt8.random(in: .min ... .max)) }.joined()
    }

    /// The report in a message from the page, or nil when it is not one this
    /// window was opened to receive.
    func report(from body: Any) -> Report? {
        guard let message = body as? [String: Any], message["nonce"] as? String == nonce,
              JSONSerialization.isValidJSONObject(message),
              let size = try? JSONSerialization.data(withJSONObject: message).count, size <= Self.messageLimit else {
            return nil
        }
        switch message["type"] as? String {
        case "exit": return .left
        case "error": return .failed
        case "result":
            guard let token = message["token"] as? String, !token.isEmpty, token.utf8.count <= Self.tokenLimit,
                  let metadata = message["metadata"] as? [String: Any],
                  let data = try? JSONSerialization.data(withJSONObject: metadata), data.count <= Self.metadataLimit,
                  let value = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
            return .result(token: token, metadata: value)
        default: return nil
        }
    }

    /// Whether a frame inside the page may show `url`.
    func allowsFrame(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" || url.absoluteString == "about:srcdoc" { return true }
        guard url.scheme == "https", url.user == nil, url.password == nil, let host = url.host?.lowercased() else { return false }
        return frames.contains { origin in
            let isWildcard = origin.hasPrefix("https://*.")
            let plain = isWildcard ? origin.replacingOccurrences(of: "https://*.", with: "https://") : origin
            guard let allowed = URLComponents(string: plain), allowed.scheme == "https", allowed.path.isEmpty,
                  allowed.query == nil, allowed.fragment == nil, allowed.user == nil, allowed.password == nil,
                  let expected = allowed.host?.lowercased(), (url.port ?? 443) == (allowed.port ?? 443) else { return false }
            return isWildcard ? host.hasSuffix("." + expected) : host == expected
        }
    }
}

// swiftlint:enable nesting
