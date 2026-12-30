// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How current this phone leaves one source, for `POST /sync-state/:sourceId/frontier`.
/// Every time is ISO 8601 in UTC.
struct SourceFrontierReport: Encodable, Equatable {
    struct Queued: Encodable, Equatable {
        let count: Int
        let oldestAt: String?
    }

    /// When the pass began reading the phone's data. Whatever happened after may be missing.
    let readStartedAt: String
    let sentAt: String
    /// What the pass could not read, in the source's words.
    let gaps: [String]?
    /// How long this phone usually leaves between two passes.
    let normalDelayMs: Int
    /// What was read and still waits on the phone.
    let queued: Queued?
}

extension GatewayClient {
    /// False when the gateway does not take reports.
    func reportFrontier(
        _ report: SourceFrontierReport,
        sourceId: String,
        timeout: TimeInterval
    ) async throws
        -> Bool {
        var request = try authorizedRequest(
            method: "POST", path: "/sync-state/\(percentEncodePath(sourceId))/frontier"
        )
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(report)
        request.timeoutInterval = timeout
        let (data, http) = try await response(to: request)
        switch http.statusCode {
        case 200 ... 299: return true
        case 404: return false
        default:
            throw Error.serverError(status: http.statusCode, body: String(data: data, encoding: .utf8) ?? "")
        }
    }
}
