// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import Omnesis

/// Per-task redirects are refused; the existing session retains its TLS pin delegate.
final class ArtifactRedirectRefusal: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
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

/// A local completion fact survives cancellation of the issuing presentation scope.
final class DesktopArtifactSaveReceipt: @unchecked Sendable {
    struct Copy: Sendable {
        let destination: URL
        let bytes: Int64
    }

    private let lock = NSLock()
    private var copy: Copy?

    var committedCopy: Copy? {
        lock.lock()
        defer { lock.unlock() }
        return copy
    }

    func record(_ copy: Copy) {
        lock.lock()
        defer { lock.unlock() }
        self.copy = copy
    }
}

actor DesktopArtifactDownloader {
    private let beforeCommit: (@Sendable () -> Void)?
    private let confirm: GatewayStepUp.Confirm

    /// - Parameter confirm: how the owner confirms a readable copy with their passkey, when the library asks for it.
    init(beforeCommit: (@Sendable () -> Void)? = nil, confirm: @escaping GatewayStepUp.Confirm = DesktopStepUpBrowser.confirm) {
        self.beforeCommit = beforeCommit
        self.confirm = confirm
    }

    func save(
        _ artifact: DesktopArtifact,
        api: DesktopAPI,
        destination: URL,
        readableExport: Bool = false,
        didCommit: @escaping @Sendable (DesktopArtifactSaveReceipt.Copy) -> Void = { _ in },
        progress: @escaping @Sendable (Int64) -> Void
    ) async throws {
        try Task.checkCancellation()
        guard artifact.valid else { throw DesktopAPIError.message("Refresh the backup list before saving this item.") }
        guard !readableExport || artifact.kind == "export"
        else { throw DesktopAPIError.message("Readable downloads are available for data exports only.") }
        let action = readableExport ? "readable-download" : "download"
        var request = try api.authorizedRequest(
            "admin/artifacts/\(artifact.id)/\(action)",
            method: readableExport ? "POST" : "GET",
            accept: "application/x-tar"
        )
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = readableExport ? 6 * 60 * 60 : 70
        if readableExport {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data(#"{"acknowledgeUnencryptedCopy":true}"#.utf8)
        }
        let file = try PrivateSaveFile(url: destination)
        do {
            let (bytes, response) = try await answer(to: request, api: api)
            guard let response = response as? HTTPURLResponse, response.statusCode == 200,
                  response.value(forHTTPHeaderField: "Content-Type")?.split(separator: ";").first?.lowercased() == "application/x-tar"
            else {
                if readableExport, (response as? HTTPURLResponse)?.statusCode == 400 {
                    throw DesktopAPIError
                        .message(
                            "Create a new export before saving readable JSON or CSV files. You can still save the stored encrypted copy."
                        )
                }
                throw DesktopAPIError.message("The library refused this download. Refresh the list and try again.")
            }
            var chunk = Data()
            chunk.reserveCapacity(65536)
            var received: Int64 = 0
            var archive = DesktopTarCompletion()
            let clock = ContinuousClock()
            var lastProgress = clock.now
            for try await byte in bytes {
                chunk.append(byte)
                if chunk.count == 65536 {
                    try archive.append(chunk)
                    try file.append(chunk)
                    received += Int64(chunk.count)
                    chunk.removeAll(keepingCapacity: true)
                    if lastProgress.duration(to: clock.now) >= .milliseconds(200) {
                        progress(received)
                        lastProgress = clock.now
                    }
                }
            }
            try Task.checkCancellation()
            if !chunk.isEmpty { try archive.append(chunk)
                try file.append(chunk)
                received += Int64(chunk.count)
            }
            guard received >= 1024,
                  response.expectedContentLength < 0 || received == response.expectedContentLength else {
                throw DesktopAPIError.message("The download was incomplete. No backup was saved.")
            }
            try archive.finish()
            beforeCommit?()
            try Task.checkCancellation()
            try file.finish()
            didCommit(.init(destination: destination, bytes: received))
            progress(received)
        } catch {
            file.discard()
            throw error
        }
    }

    /// The library's answer, once the owner confirmed the request if the library asked for that.
    private func answer(to request: URLRequest, api: DesktopAPI) async throws -> (URLSession.AsyncBytes, URLResponse) {
        let session = api.session
        let transport = api.transport
        let stepUp = GatewayStepUp(request: { try await transport.data(for: $0) }, confirm: confirm)
        var answer = try await session.bytes(for: request, delegate: ArtifactRedirectRefusal())
        for _ in 0 ..< GatewayStepUp.maxConfirmations {
            guard (answer.1 as? HTTPURLResponse)?.statusCode == 428 else { break }
            var refusal = Data()
            for try await byte in answer.0.prefix(65536) {
                refusal.append(byte)
            }
            guard let confirmed = try await stepUp.confirmed(request, refusedWith: (refusal, answer.1)) else { break }
            answer = try await session.bytes(for: confirmed, delegate: ArtifactRedirectRefusal())
        }
        return answer
    }
}
