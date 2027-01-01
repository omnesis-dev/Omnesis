// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Server-sent event streams the gateway serves to an admin screen: opening
// one, and cutting its lines into events. What an event means is each
// stream's own parser's business.

/// One event of a stream: its name and its data, lines joined by a newline.
struct GatewayServerSentEvent: Equatable {
    let event: String
    let data: String

    /// The data decoded as JSON, or nil when it is not the shape asked for.
    func decode<T: Decodable>(_ type: T.Type) -> T? {
        guard let payload = data.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(type, from: payload)
    }
}

/// Reads an event stream line by line, yielding an event at the blank line
/// that ends it. An event without data yields nothing.
struct GatewayServerSentEventParser {
    private var event = ""
    private var data = ""

    mutating func consume(line raw: String) -> GatewayServerSentEvent? {
        let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
        if line.isEmpty {
            defer {
                event = ""
                data = ""
            }
            return data.isEmpty ? nil : GatewayServerSentEvent(event: event, data: data)
        }
        if line.hasPrefix("event:") {
            event = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("data:") {
            if !data.isEmpty { data += "\n" }
            data += String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
        }
        return nil
    }
}

/// A session that wraps a `URLSession` and offers it for streaming reads.
public protocol GatewayStreamingSessionProviding: URLSessionLike {
    var streamingSession: URLSession { get }
}

/// The concrete session a streaming read needs. A test double has none, and
/// a streaming read is then not attempted.
func gatewayStreamingSession(_ session: URLSessionLike) -> URLSession? {
    if let provider = session as? any GatewayStreamingSessionProviding { return provider.streamingSession }
    if let routed = session as? RouteHealingSession { return routed.session }
    if let owned = session as? GatewayOwnedSession { return owned.session }
    return session as? URLSession
}

/// Opens a server-sent event stream on the gateway, re-checking how the
/// gateway is reached once when it cannot be.
func openGatewayEventStream(
    _ session: URLSession,
    request: URLRequest
) async throws
    -> (URLSession.AsyncBytes, URLResponse) {
    do {
        return try await session.bytes(for: request)
    } catch let error as URLError where error.code == .cannotConnectToHost {
        guard let routing = session.delegate as? any GatewaySocketRouting,
              await routing.verifyRouting() else { throw error }
        return try await session.bytes(for: request)
    }
}

/// Follows an admin event stream at `path`, handing over each line for the
/// stream's own parser until `onLine` returns false or the gateway closes the
/// stream. Throws `notFound` on 404, `serverError` on any other refusal, and
/// whatever the connection throws when it cannot be opened or drops.
@MainActor
func followGatewayEventStream(
    session: URLSessionLike,
    baseURL: URL,
    token: String,
    path: String,
    onLine: (String) -> Bool
) async throws {
    guard let streamingSession = gatewayStreamingSession(session) else {
        throw GatewayClient.Error.invalidResponse
    }
    guard let url = URL(string: path, relativeTo: baseURL)?.absoluteURL else {
        throw GatewayClient.Error.invalidURL
    }
    var request = URLRequest(url: url)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    request.timeoutInterval = 60
    let (bytes, response) = try await openGatewayEventStream(streamingSession, request: request)
    guard let http = response as? HTTPURLResponse else { throw GatewayClient.Error.invalidResponse }
    if http.statusCode == 404 { throw GatewayClient.Error.notFound }
    guard http.statusCode == 200 else {
        throw GatewayClient.Error.serverError(status: http.statusCode, body: "")
    }
    var lineBytes: [UInt8] = []
    for try await byte in bytes {
        try Task.checkCancellation()
        guard byte == 10 else {
            lineBytes.append(byte)
            continue
        }
        let line = String(bytes: lineBytes, encoding: .utf8) ?? ""
        lineBytes.removeAll(keepingCapacity: true)
        if !onLine(line) { return }
    }
}
