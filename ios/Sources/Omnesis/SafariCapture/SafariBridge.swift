// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Answers the Safari extension's messages. The extension's JavaScript holds
/// no gateway address, credential or certificate pin; it names a request and
/// this decides whether to send it, to the paired gateway only, with the
/// web-capture credential only.
public struct SafariBridge: Sendable {
    public typealias Transport = @Sendable (
        URLRequest,
        SafariCaptureCredentials.StoredCredential
    ) async throws
        -> (Data, HTTPURLResponse)

    /// A page's text is capped far below this by the extension.
    static let maxBodyBytes = 2 * 1024 * 1024
    static let requestTimeout: TimeInterval = 15

    private let store: PairingStore?
    private let transport: Transport

    public init(store: PairingStore?, transport: @escaping Transport) {
        self.store = store
        self.transport = transport
    }

    /// The bridge the extension runs: the shared Keychain group and the
    /// pairing's own trust rule.
    public static var live: SafariBridge {
        live(store: SafariCaptureCredentials.sharedKeychain())
    }

    /// The bridge over the pairing's own trust rule, reading the credential from `store`: the Mac's
    /// background service keeps it in a store of its own rather than a group shared with Safari.
    public static func live(store: PairingStore?) -> SafariBridge {
        SafariBridge(store: store, transport: liveTransport)
    }

    public func respond(to message: Any?) async -> [String: Any] {
        guard let message = message as? [String: Any], let type = message["type"] as? String else {
            return Self.failure("refused")
        }
        switch type {
        case "status":
            return status()
        case "request":
            return await request(message)
        default:
            return Self.failure("refused")
        }
    }

    private enum Lookup {
        /// The app is not paired, or has not yet stored a credential.
        case absent
        /// The Keychain could not be read just now; nothing is known.
        case unreadable
        case found(SafariCaptureCredentials.StoredCredential, URL)
    }

    private func lookup() -> Lookup {
        guard let store else { return .absent }
        do {
            guard let stored = try SafariCaptureCredentials.stored(keychain: store),
                  let base = stored.baseURL
            else { return .absent }
            return .found(stored, base)
        } catch {
            return .unreadable
        }
    }

    /// "Not paired" makes the extension drop the pages it holds for the
    /// pairing, so it is said only when the Keychain was read and held none.
    private func status() -> [String: Any] {
        switch lookup() {
        case .absent:
            return ["paired": false]
        case .unreadable:
            return Self.failure("unavailable")
        case .found(let stored, let base):
            guard let host = base.host else { return ["paired": false] }
            return ["paired": true, "deviceId": stored.deviceId, "gatewayHost": host]
        }
    }

    private func request(_ message: [String: Any]) async -> [String: Any] {
        guard let method = message["method"] as? String,
              let path = message["path"] as? String,
              SafariBridgeRequest.isAllowed(method: method, path: path)
        else { return Self.failure("refused") }
        let body = message["body"] as? String
        if message["body"] != nil, body == nil { return Self.failure("refused") }
        if body != nil, method == "GET" || method == "DELETE" { return Self.failure("refused") }
        if let body, body.utf8.count > Self.maxBodyBytes { return Self.failure("refused") }
        let stored: SafariCaptureCredentials.StoredCredential
        let base: URL
        switch lookup() {
        case .absent:
            return Self.failure("unpaired")
        case .unreadable:
            return Self.failure("network")
        case .found(let credential, let url):
            stored = credential
            base = url
        }
        // The extension names the device it queued its pages for. Another
        // pairing since then must not receive them.
        guard message["deviceId"] as? String == stored.deviceId else {
            return Self.failure("unpaired")
        }
        guard let url = URL(string: path, relativeTo: base)?.absoluteURL,
              url.scheme?.lowercased() == "https",
              url.host == base.host,
              url.port == base.port
        else { return Self.failure("refused") }

        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.timeoutInterval = Self.requestTimeout
        urlRequest.cachePolicy = .reloadIgnoringLocalCacheData
        urlRequest.httpShouldHandleCookies = false
        urlRequest.setValue("Bearer \(stored.token)", forHTTPHeaderField: "Authorization")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
            urlRequest.httpBody = Data(body.utf8)
        }

        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport(urlRequest, stored)
        } catch {
            return Self.failure("network")
        }
        if response.statusCode == 401, let store {
            SafariCaptureCredentials.markRejected(stored, keychain: store)
        }
        var reply: [String: Any] = [
            "ok": true,
            "status": response.statusCode,
            "body": String(data: data, encoding: .utf8) ?? "",
        ]
        if let retryAfter = response.value(forHTTPHeaderField: "Retry-After") {
            reply["retryAfter"] = retryAfter
        }
        return reply
    }

    private static func failure(_ reason: String) -> [String: Any] {
        ["ok": false, "reason": reason]
    }

    private static let liveTransport: Transport = { request, credential in
        let session: URLSession
        let pinned: PinnedSession?
        switch PairingTlsMode(rawValue: credential.tlsMode) {
        case .system:
            pinned = nil
            session = URLSession(configuration: .ephemeral)
        case .pinnedLeaf, .pinnedLeafStrict:
            guard let fingerprint = credential.fingerprint else {
                throw URLError(.secureConnectionFailed)
            }
            let strict = credential.tlsMode == PairingTlsMode.pinnedLeafStrict.rawValue
            let leaf = PinnedSession(
                fingerprintHex: fingerprint,
                host: strict ? nil : request.url?.host,
                requireCertificateValidity: strict,
                directRoute: credential.directRoute
            )
            pinned = leaf
            session = leaf.session
        case .pinnedKeyStrict:
            guard let spkiFingerprint = credential.spkiFingerprint else {
                throw URLError(.secureConnectionFailed)
            }
            let key = PinnedSession(
                spkiFingerprint: spkiFingerprint,
                host: request.url?.host,
                directRoute: credential.directRoute
            )
            pinned = key
            session = key.session
        case .legacy, .none:
            throw URLError(.secureConnectionFailed)
        }
        defer {
            pinned?.retireRouting()
            session.finishTasksAndInvalidate()
        }
        let (data, response) = try await session.data(for: request, delegate: RedirectRefusal())
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        return (data, http)
    }
}

/// The credential is for one gateway. A redirect is answered as it stands
/// rather than followed to wherever it points.
private final class RedirectRefusal: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
