// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// How a provider's sign-in comes back from the browser on this phone. The rules
// are those of `packages/core/src/sign-in-return.ts`; the shared vectors in
// `wire-fixtures/sign-in-return.json` hold both to them.

/// What a browser that reached the end of a sign-in brings back.
enum SignInReturn: Equatable {
    case code(String, scope: String?)
    /// The provider gave no access; `denied` when the person said no.
    case refused(denied: Bool)
    /// Not this sign-in's; keep waiting.
    case ignored

    private static let maxCode = 8192
    private static let maxScope = 4096

    fileprivate init(_ query: FormQuery, state: String) {
        guard query.only("state") == state else {
            self = .ignored
            return
        }
        if let refusal = query.only("error") {
            self = .refused(denied: refusal == "access_denied")
        } else if let code = query.only("code"), code.utf16.count <= Self.maxCode {
            let scope = query.only("scope").flatMap { $0.utf16.count <= Self.maxScope ? $0 : nil }
            self = .code(code, scope: scope)
        } else {
            self = .ignored
        }
    }

    /// Reads `omnesis://sign-in?…`, where the sign-in page ends for an app.
    init(appAddress: URL, state: String) {
        guard let parts = URLComponents(url: appAddress, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == SignInRoute.appScheme, parts.host?.lowercased() == "sign-in" else {
            self = .ignored
            return
        }
        self.init(FormQuery(parts), state: state)
    }
}

/// Where to listen for one sign-in, and what must arrive there.
struct SignInCatchPlan: Equatable {
    /// The host the redirect names, as the browser writes it in `Host`.
    var host: String
    var port: UInt16
    var path: String
    /// The value the provider hands back, which ties the redirect to this sign-in.
    var state: String

    /// The plan for the sign-in at `authorizationUrl`, or nil when its redirect
    /// cannot be caught here: it goes elsewhere, nothing ties it to this
    /// sign-in, or the page is served by the collector's own computer.
    init?(authorizationUrl: String) {
        guard let page = WebAddress(authorizationUrl), !page.isLoopback else { return nil }
        let query = FormQuery(page.parts)
        guard let state = query.only("state"),
              let redirect = query.only("redirect_uri").flatMap({ WebAddress($0) }),
              redirect.scheme == "http", redirect.isLoopback, !redirect.hasCredentials,
              let port = redirect.parts.port.flatMap({ UInt16(exactly: $0) }), port >= 1024 else { return nil }
        host = redirect.host
        self.port = port
        path = redirect.path
        self.state = state
    }

    init(host: String, port: UInt16, path: String, state: String) {
        self.host = host
        self.port = port
        self.path = path
        self.state = state
    }

    /// Reads one request that reached the listener. Its `Host` has to name the
    /// redirect's own address, which is what stops a website that resolves its
    /// name to this phone from talking to the listener.
    func read(method: String, host requestHost: String?, target: String) -> SignInReturn {
        guard method == "GET", target.hasPrefix("/"),
              requestHost?.lowercased() == "\(host):\(port)",
              let address = WebAddress("http://\(host):\(port)\(target)"), address.path == path else { return .ignored }
        return SignInReturn(FormQuery(address.parts), state: state)
    }
}

/// How a sign-in opened on this phone comes back to the app.
enum SignInRoute: Equatable {
    static let appScheme = "omnesis"

    /// The app listens on the loopback address the provider redirects to.
    case caught(url: URL, plan: SignInCatchPlan)
    /// The sign-in page opens the app when the provider is done.
    case throughPage(start: URL, state: String)
    /// The provider hands the sign-in to the gateway itself. Nothing comes back
    /// here: the gateway's record says when it is done.
    case endsOnGateway(url: URL)

    /// The page to open.
    var opening: URL {
        switch self {
        case .caught(let url, _), .endsOnGateway(let url): url
        case .throughPage(let start, _): start
        }
    }

    /// The route for a redirect to a loopback address.
    init?(authorizationUrl: String) {
        guard let plan = SignInCatchPlan(authorizationUrl: authorizationUrl), let url = URL(string: authorizationUrl) else { return nil }
        self = .caught(url: url, plan: plan)
    }

    /// The route through the sign-in page at `page`.
    init?(page: String, authorizationUrl: String) {
        guard let state = WebAddress(authorizationUrl).flatMap({ FormQuery($0.parts).only("state") }),
              let start = Self.pageStart(page, authorizationUrl: authorizationUrl, returnTo: "app").flatMap({ URL(string: $0) })
        else { return nil }
        self = .throughPage(start: start, state: state)
    }

    /// The page to open for a sign-in that ends on the sign-in page at `page`,
    /// or nil when that address cannot be such a page. `returnTo` is `app`, or
    /// the origin of a gateway. Everything travels after `#`, which browsers
    /// never send to a server.
    static func pageStart(_ page: String, authorizationUrl: String, returnTo: String) -> String? {
        guard let address = WebAddress(page.trimmingCharacters(in: .whitespacesAndNewlines)),
              address.parts.percentEncodedQuery == nil, address.parts.percentEncodedFragment == nil,
              !address.hasCredentials, address.staysPrivate, address.path.hasSuffix("/return"),
              returnTo == "app" || WebAddress(returnTo).map({ $0.staysPrivate && $0.origin == returnTo }) == true
        else { return nil }
        let folder = address.path.dropLast("return".count)
        let fields = "to=\(FormQuery.encode(returnTo))&next=\(FormQuery.encode(authorizationUrl))"
        return "\(address.origin)\(folder)start#\(fields)"
    }
}

/// An http or https address, with its host as browsers write it.
private struct WebAddress {
    let parts: URLComponents
    let scheme: String
    let host: String

    init?(_ text: String) {
        guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        self.parts = parts
        self.scheme = scheme
        self.host = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
    }

    var path: String {
        parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
    }

    var isLoopback: Bool {
        ["localhost", "127.0.0.1", "[::1]"].contains(host)
    }

    var hasCredentials: Bool {
        parts.user != nil || parts.password != nil
    }

    /// Encrypted, or never leaving this phone.
    var staysPrivate: Bool {
        scheme == "https" || isLoopback
    }

    var origin: String {
        let standard = scheme == "https" ? 443 : 80
        let port = parts.port.flatMap { $0 == standard ? nil : ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }
}

/// The values of a query as forms encode them, where `+` stands for a space.
private struct FormQuery {
    private let items: [(name: String, value: String)]

    init(_ parts: URLComponents) {
        items = (parts.percentEncodedQuery ?? "").split(separator: "&").map { pair in
            let halves = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(Self.decode)
            return (halves[0], halves.count > 1 ? halves[1] : "")
        }
    }

    /// The one value of `name`, or nil when it is absent, empty or repeated.
    func only(_ name: String) -> String? {
        let values = items.filter { $0.name == name }
        guard values.count == 1, let value = values.first?.value, !value.isEmpty else { return nil }
        return value
    }

    private static func decode(_ text: Substring) -> String {
        text.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? ""
    }

    private static let plain = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._ "
    )

    static func encode(_ text: String) -> String {
        (text.addingPercentEncoding(withAllowedCharacters: plain) ?? "").replacingOccurrences(of: " ", with: "+")
    }
}
