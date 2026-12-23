// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What the browsers paired to the gateway may capture. The gateway keeps the
// policy and every paired browser follows it.

private enum ScreenshotsKeys: String, CodingKey { case enabled, available }

public struct WebCapturePolicy: Decodable, Equatable, Sendable {
    /// Capture is paused: until `until` (Unix ms), or until the owner resumes
    /// it when nil.
    public struct Pause: Decodable, Equatable, Sendable {
        public let until: Double?

        public init(until: Double?) {
            self.until = until
        }
    }

    /// `available` is false when the gateway has nowhere to keep screenshots.
    public struct Screenshots: Decodable, Equatable, Sendable {
        public let enabled: Bool
        public let available: Bool

        public init(enabled: Bool, available: Bool) {
            self.enabled = enabled
            self.available = available
        }

        /// The gateway names `available` only when it is false.
        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: ScreenshotsKeys.self)
            enabled = try values.decode(Bool.self, forKey: .enabled)
            available = try values.decodeIfPresent(Bool.self, forKey: .available) ?? true
        }
    }

    public var pause: Pause?
    public var excludedDomains: [String]
    /// Nil on a gateway that predates page screenshots.
    public var screenshots: Screenshots?

    public init(pause: Pause? = nil, excludedDomains: [String] = [], screenshots: Screenshots? = nil) {
        self.pause = pause
        self.excludedDomains = excludedDomains
        self.screenshots = screenshots
    }
}

/// The policy after an exclusion, and how many captured pages were deleted
/// with it.
public struct WebDomainExclusion: Decodable, Equatable, Sendable {
    public let policy: WebCapturePolicy
    public let purged: Int
}

extension AdminClient {
    /// GET `/web-capture-policy`.
    public func webCapturePolicy() async throws -> WebCapturePolicy {
        try await webCapture("GET", "")
    }

    /// Pause capture in every paired browser until `until`, or until resumed
    /// when nil.
    public func pauseWebCapture(until: Date?) async throws -> WebCapturePolicy {
        // An open-ended pause is an explicit null, which an optional would drop.
        let value = until.map { JSONValue.int(Int64($0.timeIntervalSince1970 * 1000)) } ?? .null
        return try await webCapture("PUT", "/pause", encoder.encode(["until": value]))
    }

    public func resumeWebCapture() async throws -> WebCapturePolicy {
        try await webCapture("DELETE", "/pause")
    }

    /// Stop capturing `domain` and its subdomains; `purge` also deletes the
    /// pages already captured from it.
    public func excludeWebDomain(_ domain: String, purge: Bool) async throws -> WebDomainExclusion {
        struct Body: Encodable { let domain: String
            let purge: Bool
        }
        return try await webCapture("POST", "/excluded-domains", encoder.encode(Body(domain: domain, purge: purge)))
    }

    public func includeWebDomain(_ domain: String) async throws -> WebCapturePolicy {
        try await webCapture("DELETE", "/excluded-domains/\(percentEncode(domain))")
    }

    /// Only on a gateway whose policy carries `screenshots`.
    public func setWebScreenshots(_ enabled: Bool) async throws -> WebCapturePolicy {
        try await webCapture("PUT", "/screenshots", encoder.encode(["enabled": enabled]))
    }

    private func webCapture<T: Decodable>(_ method: String, _ path: String, _ body: Data? = nil) async throws -> T {
        let (data, _) = try await dispatch(
            method: method, path: "/web-capture-policy\(path)", body: body, fresh: method == "GET"
        )
        return try decodeOrThrow(T.self, from: data)
    }
}
