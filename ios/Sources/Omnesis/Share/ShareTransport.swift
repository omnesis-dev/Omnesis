// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The extension has access to a single device-only Keychain group. The
/// original pairing and every other extension's Keychain group stay private.
struct ShareAccess: Sendable {
    static let key = "share.credential.v1"
    static let options = "share.preferences.v1"
    static let imageUnderstanding = "share.image-understanding.v1"
    let keychain: any PairingStore

    static var current: ShareAccess? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "OmnesisShareAccessGroup") as? String,
              !group.isEmpty else { return nil }
        return ShareAccess(keychain: Keychain(service: "dev.omnesis.ios.share", accessGroup: group))
    }

    static func outbox() throws -> ShareOutbox {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "OmnesisShareContainer") as? String,
              let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { throw ShareError.unavailable }
        return try ShareOutbox(root: url.appendingPathComponent("Shares", isDirectory: true))
    }

    func read() throws -> ExtensionGatewayCredential {
        guard let raw = try keychain.get(Self.key),
              let credential = try? JSONDecoder().decode(ExtensionGatewayCredential.self, from: Data(raw.utf8)),
              credential.isSecure, credential.shareOwner != nil else { throw ShareError.unavailable }
        return credential
    }

    func publish(_ credential: ExtensionGatewayCredential?) throws {
        guard let credential, credential.isSecure, credential.shareOwner != nil else {
            try keychain.delete(Self.key)
            return
        }
        if (try? read()) != credential {
            let raw = try JSONEncoder().encode(credential)
            guard let value = String(data: raw, encoding: .utf8) else { throw ShareError.unavailable }
            try keychain.set(value, forKey: Self.key)
        }
    }

    /// Whether the paired gateway has Image Understanding on, as the app last
    /// read it. Kept by pairing, so it never speaks for another gateway.
    func keepsSmallCopies() -> Bool {
        guard let credential = try? read() else { return false }
        return (try? keychain.get(Self.imageUnderstanding)) == credential.authorityID
    }

    func record(imageUnderstanding on: Bool) throws {
        guard on else {
            try keychain.delete(Self.imageUnderstanding)
            return
        }
        guard !keepsSmallCopies() else { return }
        try keychain.set(read().authorityID, forKey: Self.imageUnderstanding)
    }

    func preferences() throws -> SharePreferences {
        guard let raw = try keychain.get(Self.options) else { return SharePreferences() }
        return try JSONDecoder().decode(SharePreferences.self, from: Data(raw.utf8))
    }

    func save(_ preferences: SharePreferences) throws {
        let raw = try JSONEncoder().encode(preferences)
        guard let value = String(data: raw, encoding: .utf8) else { throw ShareError.unavailable }
        try keychain.set(value, forKey: Self.options)
    }
}

extension ExtensionGatewayCredential {
    var shareOwner: NotePairingOwner? {
        NotePairingOwner(baseURL: url, deviceId: deviceId)
    }

    func shareSession() -> URLSession {
        if tlsMode == "pinned-key-strict", let spkiFingerprint {
            return PinnedSession(spkiFingerprint: spkiFingerprint, host: url.host, directRoute: directRoute).session
        }
        if tlsMode != "system", let fingerprint {
            return PinnedSession(
                fingerprintHex: fingerprint,
                host: tlsMode == "pinned-leaf-strict" ? nil : url.host,
                requireCertificateValidity: tlsMode == "pinned-leaf-strict",
                directRoute: directRoute
            ).session
        }
        return URLSession(configuration: .ephemeral)
    }
}

private final class ShareRedirectPolicy: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct ShareTransport: Sendable {
    typealias Request = @Sendable (URLRequest, URL?) async throws -> (Data, URLResponse)
    let access: ShareAccess
    var request: Request?

    private func perform(
        _ entry: ShareOutbox.Entry,
        suffix: String,
        file: URL? = nil,
        body: Data? = nil,
        timeout: TimeInterval = 30
    ) async throws
        -> Data {
        try Task.checkCancellation()
        let credential = try access.read()
        guard credential.shareOwner == entry.owner, UUID(uuidString: entry.noteId) != nil,
              let url = URL(string: "/notes/share" + suffix, relativeTo: credential.url)?.absoluteURL
        else { throw ShareError.ownerChanged }
        var target = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        target.httpMethod = file != nil || body != nil ? "POST" : "GET"
        target.setValue("Bearer \(credential.token)", forHTTPHeaderField: "Authorization")
        target.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        target.httpShouldHandleCookies = false
        if file != nil {
            target.setValue("multipart/form-data; boundary=\(entry.boundary)", forHTTPHeaderField: "Content-Type")
        }
        if let body {
            target.setValue("application/json", forHTTPHeaderField: "Content-Type")
            target.httpBody = body
        }
        let data: Data
        let response: URLResponse
        if let request {
            (data, response) = try await request(target, file)
        } else {
            let session = credential.shareSession()
            defer { session.finishTasksAndInvalidate() }
            if let file {
                (data, response) = try await session.upload(for: target, fromFile: file, delegate: ShareRedirectPolicy())
            } else {
                (data, response) = try await session.data(for: target, delegate: ShareRedirectPolicy())
            }
        }
        try Task.checkCancellation()
        guard try access.read() == credential else { throw ShareError.ownerChanged }
        guard let http = response as? HTTPURLResponse, http.url == url else { throw ShareError.invalidResponse }
        guard (200 ... 299).contains(http.statusCode) else { throw ShareError.rejected(http.statusCode) }
        return data
    }

    func deliver(_ entry: ShareOutbox.Entry, in outbox: ShareOutbox, timeout: TimeInterval = 30) async throws {
        guard entry.pending else { return }
        guard entry.filePolicy == 1 else {
            try outbox.update(entry, refusal: 415)
            throw ShareError.rejected(415)
        }
        do {
            let data = try await perform(entry, suffix: "", file: outbox.body(for: entry), timeout: timeout)
            let receipt = try ShareReceipt.verified(data, id: entry.noteId)
            try outbox.update(entry, receipt: receipt)
        } catch ShareError.rejected(let status) {
            try outbox.update(entry, refusal: status)
            throw ShareError.rejected(status)
        }
    }

    func receipt(_ entry: ShareOutbox.Entry, summary: Bool = false) async throws -> ShareReceipt {
        let query = summary ? "?summary=1" : ""
        let data = try await perform(entry, suffix: "/\(entry.noteId)" + query)
        return try ShareReceipt.verified(data, id: entry.noteId)
    }

    func enrich(_ entry: ShareOutbox.Entry, index: Int, depth: SharePreferences.Depth) async throws {
        struct Enrichment: Encodable {
            let index: Int
            let enrich: SharePreferences.Depth
        }
        let body = try JSONEncoder().encode(Enrichment(index: index, enrich: depth))
        let data = try await perform(entry, suffix: "/\(entry.noteId)/enrich", body: body)
        _ = try ShareReceipt.verified(data, id: entry.noteId)
    }

    func original(_ entry: ShareOutbox.Entry, index: Int) async throws -> Data {
        try await perform(entry, suffix: "/\(entry.noteId)/original/\(index)")
    }
}
