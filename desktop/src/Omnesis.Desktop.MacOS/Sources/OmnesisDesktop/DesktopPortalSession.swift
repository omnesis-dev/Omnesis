// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis

/// Login carries a token in the body. Never replay it or the session headers at a redirect.
private final class OwnerRedirectGuard: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// The owner session this Mac opened with its library, kept for the life of one connection (one
/// `DesktopAPI`). Concurrent requests share a single sign-in.
actor DesktopOwnerSessionCache {
    private var transport: URLSession?

    deinit { transport?.invalidateAndCancel() }

    /// The joined app's loopback proxy admits bearer requests only. Use the paired
    /// HTTPS identity for cookie requests, including the initial owner sign-in.
    func data(for request: URLRequest, api: DesktopAPI) async throws -> (Data, URLResponse) {
        let client: URLSession
        if let route = api.connection.capture {
            if let transport {
                client = transport
            } else {
                let pin = route.spkiFingerprint ?? route.fingerprint
                guard pin.utf8.count == 64, pin.allSatisfy(\.isHexDigit) else { throw URLError(.serverCertificateUntrusted) }
                let pinned: PinnedSession
                if let key = route.spkiFingerprint {
                    let candidates = (route.directCandidates ?? []).map { GatewayDirectCandidate(address: $0.address, port: $0.port) }
                    let direct = try GatewayDirectRoute.maintained(origin: route.url, candidates: candidates)
                    pinned = PinnedSession(spkiFingerprint: key, host: route.url.host, directRoute: direct)
                } else {
                    pinned = PinnedSession(fingerprintHex: route.fingerprint)
                }
                if let injected = api.sessionOverride {
                    client = injected
                } else {
                    client = pinned.session
                    transport = client
                }
            }
        } else {
            client = api.session
        }
        return try await DesktopLibrarySession(reads: client).data(for: request, delegate: OwnerRedirectGuard())
    }

    private var session: DesktopPortalSession?
    private var opening: Task<DesktopPortalSession, Error>?

    func session(open: @escaping @Sendable () async throws -> DesktopPortalSession) async throws -> DesktopPortalSession {
        if let session { return session }
        if let opening { return try await opening.value }
        let task = Task { try await open() }
        opening = task
        defer { opening = nil }
        let opened = try await task.value
        session = opened
        return opened
    }

    /// Forgets `stale` so the next request signs in again; a newer session is kept.
    func forget(_ stale: DesktopPortalSession) {
        if session == stale { session = nil }
    }
}

/// Requests the library accepts only from the owner's signed-in session, not from an app token:
/// privacy policy changes and an assistant's access (its level's rules, moving it, disconnecting
/// it). This Mac signs in with its own token the way the web page does (`POST /portal/api/login`),
/// then sends the session cookie and its synchronizer token with each change. A session the
/// library no longer accepts is opened again once.
extension DesktopAPI {
    func ownerRequest<T: Decodable>(_ method: String, _ path: String, body: [String: Any]? = nil) async throws -> T {
        try await JSONDecoder().decode(T.self, from: ownerData(method, path, body: body))
    }

    func ownerMutate(_ method: String, _ path: String, body: [String: Any]? = nil) async throws {
        _ = try await ownerData(method, path, body: body)
    }

    private func ownerData(_ method: String, _ path: String, body: [String: Any]?) async throws -> Data {
        let url = try libraryURL(path)
        let payload = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        var renewed = false
        while true {
            let owner = try await ownerSession.session { [self] in try await signInOwner() }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.httpShouldHandleCookies = false
            request.setValue(owner.cookie, forHTTPHeaderField: "Cookie")
            request.setValue(owner.csrfToken, forHTTPHeaderField: "X-Omnesis-CSRF")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.timeoutInterval = 70
            if let payload {
                request.httpBody = payload
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (data, response) = try await ownerSession.data(for: request, api: self)
            guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            if DesktopPortalSession.needsNewSession(status: response.statusCode), !renewed {
                await ownerSession.forget(owner)
                renewed = true
                continue
            }
            guard (200 ..< 300).contains(response.statusCode) else { throw Self.ownerRefusal(response.statusCode, data) }
            return data
        }
    }

    private func signInOwner() async throws -> DesktopPortalSession {
        struct Reply: Decodable { let csrfToken: String? }
        var request = try URLRequest(url: libraryURL("portal/api/login"))
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["token": connection.token])
        request.timeoutInterval = 30
        let (data, response) = try await ownerSession.data(for: request, api: self)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200 ..< 300).contains(response.statusCode) else { throw Self.ownerRefusal(response.statusCode, data) }
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        guard let owner = DesktopPortalSession.from(
            setCookie: response.value(forHTTPHeaderField: "Set-Cookie"), csrfToken: reply.csrfToken
        ) else {
            throw DesktopAPIError.message("Your library didn’t open a session for this change. Try again.")
        }
        return owner
    }

    private func libraryURL(_ path: String) throws -> URL {
        let base = connection.capture?.url ?? connection.url
        guard connection.capture == nil || base.scheme == "https",
              base.host != nil, base.user == nil, base.password == nil, base.query == nil, base.fragment == nil,
              base.path.isEmpty || base.path == "/",
              !path.hasPrefix("/"), !path.contains("://"),
              let url = URL(string: path, relativeTo: base)?.absoluteURL,
              url.host == base.host, url.port == base.port, url.scheme == base.scheme, url.user == nil, url.password == nil else {
            throw DesktopAPIError.message("Omnesis received an invalid request path.")
        }
        return url
    }

    private static func ownerRefusal(_ status: Int, _ data: Data) -> DesktopAPIError {
        let refusal = DesktopPortalRefusal(status: status, body: data)
        return .refusal(status: status, code: refusal.code, message: refusal.message)
    }
}
