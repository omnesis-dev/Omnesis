// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation

/// The library's access decisions (an assistant's permissions, its access level, disconnecting it)
/// are taken only by a signed-in portal session, never by a bearer token. The app signs in the way
/// the portal does, with its own credential (`POST /portal/api/login`), and sends those requests
/// with the session cookie and the synchronizer token the sign-in returned. The session is kept in
/// memory for the credential that opened it and opened again when the library no longer accepts it.
actor DesktopPortalSessions {
    static let shared = DesktopPortalSessions()

    struct Session: Equatable {
        /// The `name=value` pair of the session cookie, as the `Cookie` header carries it.
        let cookie: String
        let csrfToken: String
    }

    private var sessions: [String: Session] = [:]
    private var opening: [String: Task<Session, Error>] = [:]

    /// One session per library address and credential: a replaced credential never reuses one.
    static func key(_ connection: DesktopConnection) -> String {
        "\(connection.url.absoluteString)\n\(connection.token)"
    }

    func session(for api: DesktopAPI) async throws -> Session {
        let key = Self.key(api.connection)
        if let session = sessions[key] { return session }
        if let pending = opening[key] { return try await pending.value }
        let task = Task { try await Self.open(api) }
        opening[key] = task
        defer { opening[key] = nil }
        let session = try await task.value
        sessions[key] = session
        return session
    }

    /// Forgets `session` so the next request signs in again; a newer session is kept.
    func discard(_ session: Session, for api: DesktopAPI) {
        let key = Self.key(api.connection)
        if sessions[key] == session { sessions[key] = nil }
    }

    private static func open(_ api: DesktopAPI) async throws -> Session {
        guard let url = URL(string: "portal/api/login", relativeTo: api.connection.url)?.absoluteURL else {
            throw DesktopAPIError.message("Omnesis received an invalid library address.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["token": api.connection.token])
        let (data, response) = try await api.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200 ..< 300).contains(http.statusCode) else { throw DesktopPortalRequest.refusal(http, data) }
        struct Reply: Decodable { let csrfToken: String }
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        guard let cookie = cookiePair(http.value(forHTTPHeaderField: "Set-Cookie")) else {
            throw DesktopAPIError.message("Your library did not open a session for this change. Try again.")
        }
        return Session(cookie: cookie, csrfToken: reply.csrfToken)
    }

    /// The `name=value` pair a `Set-Cookie` header sets, without its attributes.
    static func cookiePair(_ header: String?) -> String? {
        guard let first = header?.split(separator: ";", maxSplits: 1).first else { return nil }
        let pair = first.trimmingCharacters(in: .whitespaces)
        guard let equals = pair.firstIndex(of: "="), equals != pair.startIndex,
              pair[pair.index(after: equals)...].isEmpty == false else { return nil }
        return pair
    }
}

/// Requests the library accepts only from a portal session.
enum DesktopPortalRequest {
    /// Sends one request as the portal would. A session the library no longer accepts (401, or 403
    /// for a session it does not recognise) is replaced once and the request sent again.
    static func send<T: Decodable>(
        _ api: DesktopAPI,
        _ method: String,
        _ path: String,
        body: [String: Any]? = nil,
        sessions: DesktopPortalSessions = .shared
    ) async throws
        -> T {
        var retried = false
        while true {
            let session = try await sessions.session(for: api)
            let (data, response) = try await dispatch(api, method, path, body: body, session: session)
            if response.statusCode == 401 || response.statusCode == 403, !retried {
                retried = true
                await sessions.discard(session, for: api)
                continue
            }
            guard (200 ..< 300).contains(response.statusCode) else { throw refusal(response, data) }
            return try JSONDecoder().decode(T.self, from: data)
        }
    }

    static func mutate(_ api: DesktopAPI, _ method: String, _ path: String, body: [String: Any]? = nil) async throws {
        let _: DesktopAPI.LooseReply = try await send(api, method, path, body: body)
    }

    private static func dispatch(
        _ api: DesktopAPI,
        _ method: String,
        _ path: String,
        body: [String: Any]?,
        session: DesktopPortalSessions.Session
    ) async throws
        -> (Data, HTTPURLResponse) {
        guard !path.hasPrefix("/"), !path.contains("://"),
              let url = URL(string: path, relativeTo: api.connection.url)?.absoluteURL,
              url.host == api.connection.url.host, url.port == api.connection.url.port,
              url.scheme == api.connection.url.scheme else {
            throw DesktopAPIError.message("Omnesis received an invalid request path.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.timeoutInterval = 70
        request.setValue(session.cookie, forHTTPHeaderField: "Cookie")
        request.setValue(session.csrfToken, forHTTPHeaderField: "X-Omnesis-CSRF")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await api.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }

    /// The library's refusal as the rest of the app reports it: its `error` code or sentence.
    static func refusal(_ response: HTTPURLResponse, _ data: Data) -> DesktopAPIError {
        struct Body: Decodable {
            let error: String?
            let code: String?
            let message: String?
        }
        let body = try? JSONDecoder().decode(Body.self, from: data)
        return .refusal(
            status: response.statusCode,
            code: body?.code ?? body?.error,
            message: body?.message ?? body?.error ?? "Omnesis could not complete this request (\(response.statusCode))."
        )
    }
}
