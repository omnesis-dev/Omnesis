// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Where to listen for the redirect that ends one sign-in, and what must arrive there.
///
/// A provider ends its sign-in by sending the browser to `localhost`, which is this Mac even when
/// another computer collects the source. The rules are those of `packages/core/src/sign-in-return.ts`,
/// and `wire-fixtures/sign-in-return.json` holds every implementation to them.
public struct DesktopSignInPlan: Equatable, Sendable {
    /// The host the redirect names, as the browser writes it in `Host`.
    public let host: String
    public let port: UInt16
    public let path: String
    /// The value the provider hands back, which ties the redirect to this sign-in.
    public let state: String

    public init(host: String, port: UInt16, path: String, state: String) {
        self.host = host
        self.port = port
        self.path = path
        self.state = state
    }

    fileprivate static let loopback: Set<String> = ["localhost", "127.0.0.1", "[::1]"]

    /// Nil when the redirect cannot be caught on this Mac: it goes elsewhere, nothing ties it to this
    /// sign-in, or the sign-in page is itself served by the collector's own computer.
    public init?(authorizationURL: String) {
        guard let page = URLComponents(string: authorizationURL),
              let scheme = page.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let pageHost = Self.hostname(page), !Self.loopback.contains(pageHost) else { return nil }
        let query = DesktopSignInQuery(page.percentEncodedQuery)
        guard let state = query.only("state"),
              let address = query.only("redirect_uri"), let redirect = URLComponents(string: address),
              redirect.scheme?.lowercased() == "http",
              let host = Self.hostname(redirect), Self.loopback.contains(host),
              redirect.user ?? "" == "", redirect.password ?? "" == "",
              let port = redirect.port.flatMap(UInt16.init(exactly:)), port >= 1024 else { return nil }
        let path = redirect.percentEncodedPath
        self.init(host: host, port: port, path: path.isEmpty ? "/" : path, state: state)
    }

    /// The host as a browser writes it: lower case, with brackets around an IPv6 address.
    fileprivate static func hostname(_ url: URLComponents) -> String? {
        guard let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        return host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
    }
}

/// What a request that reached the listener means for the sign-in.
public enum DesktopSignInReturn: Equatable, Sendable {
    case code(String, scope: String?)
    /// The provider sent the browser back with a refusal; `denied` when the person declined.
    case refused(denied: Bool)

    private static let longestCode = 8192
    private static let longestScope = 4096

    /// Nil when the request is not the redirect of `plan`. `host` is the request's `Host` header: it has
    /// to name the redirect's own address, which stops a website that resolves its name to this Mac.
    public init?(_ plan: DesktopSignInPlan, method: String, host: String?, target: String) {
        guard method == "GET", host?.lowercased() == "\(plan.host):\(plan.port)" else { return nil }
        let address = target.prefix { $0 != "#" }.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        guard address.first.map(String.init) == plan.path else { return nil }
        let query = DesktopSignInQuery(address.count > 1 ? String(address[1]) : nil)
        guard query.only("state") == plan.state else { return nil }
        if let refusal = query.only("error") {
            self = .refused(denied: refusal == "access_denied")
            return
        }
        guard let code = query.only("code"), code.utf16.count <= Self.longestCode else { return nil }
        self = .code(code, scope: query.only("scope").flatMap { $0.utf16.count <= Self.longestScope ? $0 : nil })
    }

    /// What a person pasted to finish the sign-in at `authorizationURL`: the address of its last page, or
    /// the bare code. Nil when it is an address this sign-in did not end on.
    public init?(pasted text: String, authorizationURL: String?) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.range(of: "^https?://", options: [.regularExpression, .caseInsensitive]) != nil else {
            self = .code(text.removingPercentEncoding ?? text, scope: nil)
            return
        }
        guard let address = URLComponents(string: text) else { return nil }
        let query = address.percentEncodedQuery
        guard let plan = authorizationURL.flatMap(DesktopSignInPlan.init(authorizationURL:)) else {
            guard let code = DesktopSignInQuery(query).only("code") else { return nil }
            self = .code(code, scope: nil)
            return
        }
        guard address.scheme?.lowercased() == "http", let host = DesktopSignInPlan.hostname(address) else { return nil }
        let path = address.percentEncodedPath.isEmpty ? "/" : address.percentEncodedPath
        self.init(plan, method: "GET", host: "\(host):\(address.port ?? 80)", target: "\(path)?\(query ?? "")")
    }
}

/// A sign-in page, which takes a provider's sign-in on to the library it was started from.
public enum DesktopReturnPage {
    /// The address that opens `authorizationURL` through the page whose return address is `page`, or nil
    /// when that is no such page. `library` is the library's origin. Everything travels after `#`, which
    /// browsers never send to a server.
    public static func start(_ page: String, authorizationURL: String, library: String) -> String? {
        guard let address = URLComponents(string: page.trimmingCharacters(in: .whitespacesAndNewlines)),
              address.percentEncodedQuery == nil, address.percentEncodedFragment == nil,
              address.user == nil, address.password == nil,
              address.percentEncodedPath.hasSuffix("/return"), let origin = origin(address),
              URLComponents(string: library).flatMap(origin(_:)) == library else { return nil }
        let folder = address.percentEncodedPath.dropLast("return".count)
        return "\(origin)\(folder)start#to=\(DesktopSignInQuery.encode(library))&next=\(DesktopSignInQuery.encode(authorizationURL))"
    }

    /// The origin of `url` as a browser writes it, or nil when a sign-in must not pass through there:
    /// only https is safe, or http that stays on this Mac.
    public static func origin(_ url: URL) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: true).flatMap(origin(_:))
    }

    private static func origin(_ url: URLComponents) -> String? {
        guard let scheme = url.scheme?.lowercased(), let host = DesktopSignInPlan.hostname(url),
              scheme == "https" || (scheme == "http" && DesktopSignInPlan.loopback.contains(host)) else { return nil }
        let usual = scheme == "https" ? 443 : 80
        let port = url.port.flatMap { $0 == usual ? nil : ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }
}

/// A query read as a browser writes a form: `+` is a space.
private struct DesktopSignInQuery {
    private var values: [String: [String]] = [:]

    init(_ query: String?) {
        for pair in (query ?? "").split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(Self.decode)
            values[parts[0], default: []].append(parts.count > 1 ? parts[1] : "")
        }
    }

    private static func decode(_ text: Substring) -> String {
        let spaced = text.replacingOccurrences(of: "+", with: " ")
        return spaced.removingPercentEncoding ?? spaced
    }

    private static let plain = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._ "
    )

    static func encode(_ text: String) -> String {
        (text.addingPercentEncoding(withAllowedCharacters: plain) ?? "").replacingOccurrences(of: " ", with: "+")
    }

    /// The one value of `name`, or nil when it is absent, empty or repeated.
    func only(_ name: String) -> String? {
        guard let found = values[name], found.count == 1, !found[0].isEmpty else { return nil }
        return found[0]
    }
}
