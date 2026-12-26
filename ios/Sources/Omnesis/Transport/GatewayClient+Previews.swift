// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The small copy of one picture, for `PUT /documents/preview`.
public struct DocumentPreviewUpload: Encodable, Equatable, Sendable {
    public let providerId: String
    public let sourceId: String
    public let externalId: String
    public let contentType: String
    public let width: Int
    public let height: Int
    /// ISO-8601 with an offset.
    public let capturedAt: String
    /// Encoded as base64.
    public let image: Data
}

/// What the gateway did with a small copy.
public enum DocumentPreviewUploadResult: Equatable, Sendable {
    case accepted
    /// The gateway does not have the document yet.
    case documentMissing
    /// The owner deleted the document for good.
    case documentDeleted
    /// This picture will never be accepted as it is.
    case refused
    /// The gateway keeps no copies for this source.
    case notKept
    /// The gateway asks for a pause; `retryAfter` when it says how long.
    case busy(retryAfter: TimeInterval?)
    /// The gateway has no room for more copies now.
    case outOfSpace(retryAfter: TimeInterval?)
    /// Nothing can be said about the picture: try again on a later pass.
    case failed
}

extension GatewayClient {
    /// PUT `/documents/preview` — store or replace the small copy of a
    /// document already on the gateway. `unmeteredOnly` keeps the request off
    /// cellular, hotspots and Low Data Mode even when the network changes
    /// after the caller looked.
    public func putDocumentPreview(
        _ upload: DocumentPreviewUpload,
        unmeteredOnly: Bool
    ) async throws
        -> DocumentPreviewUploadResult {
        var request = try authorizedRequest(method: "PUT", path: "/documents/preview")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(upload)
        if unmeteredOnly {
            request.allowsExpensiveNetworkAccess = false
            request.allowsConstrainedNetworkAccess = false
        }
        let (data, http) = try await response(to: request)
        return Self.previewUploadResult(
            status: http.statusCode,
            code: GatewayErrorEnvelope.parse(data)?.code,
            retryAfter: http.value(forHTTPHeaderField: "Retry-After")
        )
    }

    /// DELETE `/documents/previews` — remove every small copy this device's
    /// stream of `sourceId` holds. The documents and their text stay.
    @discardableResult
    public func deleteDocumentPreviews(sourceId: String) async throws -> Int {
        struct Receipt: Decodable { let deleted: Int? }
        var components = URLComponents()
        components.path = "/documents/previews"
        components.queryItems = [URLQueryItem(name: "sourceId", value: sourceId)]
        let request = try authorizedRequest(method: "DELETE", path: components.string ?? components.path)
        let (data, http) = try await response(to: request)
        switch http.statusCode {
        case 200 ... 299:
            return (try? JSONDecoder().decode(Receipt.self, from: data))?.deleted ?? 0
        case 401:
            throw Error.unauthorized
        case 403:
            throw Error.forbidden
        case 404:
            throw Error.notFound
        default:
            throw Error.serverError(status: http.statusCode, body: String(data: data, encoding: .utf8) ?? "")
        }
    }

    static func previewUploadResult(status: Int, code: String?, retryAfter: String?) -> DocumentPreviewUploadResult {
        switch (status, code) {
        case (200 ... 299, _): .accepted
        case (404, "PREVIEW_DOCUMENT_NOT_FOUND"): .documentMissing
        case (409, "PREVIEWS_NOT_ACCEPTED"), (409, "PREVIEWS_UNAVAILABLE"): .notKept
        case (410, _): .documentDeleted
        case (400, _), (413, _), (415, _), (422, _): .refused
        case (429, _), (503, _): .busy(retryAfter: retryAfter.flatMap { delay(fromRetryAfter: $0) })
        case (507, _): .outOfSpace(retryAfter: retryAfter.flatMap { delay(fromRetryAfter: $0) })
        default: .failed
        }
    }

    /// `Retry-After` as seconds from now: a number of seconds or an HTTP date.
    static func delay(fromRetryAfter value: String, now: Date = Date()) -> TimeInterval? {
        let trimmed = value.trimmingCharacters(in: .whitespaces)
        if let seconds = TimeInterval(trimmed) { return seconds.isFinite ? max(0, seconds) : nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "GMT")
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return formatter.date(from: trimmed).map { max(0, $0.timeIntervalSince(now)) }
    }

    private func authorizedRequest(method: String, path: String) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: baseURL)?.absoluteURL else { throw Error.invalidURL }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    private func response(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw Error.invalidResponse }
        return (data, http)
    }
}
