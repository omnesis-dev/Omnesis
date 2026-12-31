// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The gateway's work on the pictures it keeps, as the model pages of image
/// search and image descriptions show it: how far reading and describing them
/// has got, the copies kept for each source, and which sources can fetch their
/// pictures from before copies were kept.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class PictureWork {
    /// Nil until the gateway answered, and from one that cannot describe
    /// pictures.
    private(set) var descriptions: ImageCaptionsStatus?
    /// Nil until the gateway answered.
    private(set) var search: ImageSearchStatus?
    private(set) var copies: [KeptPictureCopies] = []
    /// Whether the gateway lets this app delete the copies of any source.
    private(set) var deletesCopies = false
    /// The sources whose copies are being deleted.
    private(set) var deletingCopies: Set<String> = []
    /// Why the last deletion did not happen, by source.
    private(set) var copiesFailures: [String: String] = [:]
    private(set) var readingAgain = false
    private(set) var readingAgainFailure: String?
    /// Nil until the gateway answered, and from one that does not list them.
    private(set) var older: [OlderPictures]?
    /// The sources whose button was just pressed.
    private(set) var asking: Set<String> = []
    private(set) var startingDescriptions = false
    /// Why the last thing asked of the descriptions did not happen.
    private(set) var failure: String?
    /// The same for older pictures, by source.
    private(set) var olderFailures: [String: String] = [:]

    @ObservationIgnored private let client: @MainActor () -> AdminClient?

    init(client: @escaping @MainActor () -> AdminClient?) {
        self.client = client
    }

    #if DEBUG
    /// Preview/snapshot seam: the gateway's answers, already read.
    init(
        descriptions: ImageCaptionsStatus? = nil,
        older: [OlderPictures]? = nil,
        copies: [KeptPictureCopies] = [],
        failure: String? = nil,
        olderFailures: [String: String] = [:],
        copiesFailures: [String: String] = [:],
        readingAgainFailure: String? = nil
    ) {
        client = { nil }
        self.descriptions = descriptions
        self.older = older
        self.failure = failure
        self.olderFailures = olderFailures
        self.copies = copies
        deletesCopies = true
        self.copiesFailures = copiesFailures
        self.readingAgainFailure = readingAgainFailure
    }
    #endif

    /// Whether the numbers are still changing.
    var isMoving: Bool {
        search?.state == .indexing || descriptions?.state == .describing || older?.contains { $0.state.underway } == true
    }

    /// Read both again. What cannot be read keeps what was last read of it.
    func refresh() async {
        guard let client = client() else { return }
        if let answer = try? await client.imageCaptions() { descriptions = answer }
        if let answer = try? await client.imageSearchDetail() {
            search = answer.status
            copies = answer.copies
            deletesCopies = answer.deletesCopies
            older = answer.olderPictures
        }
    }

    /// Keep the numbers current while a page shows them. Work that starts
    /// during the long wait shortens it.
    func follow() async {
        while !Task.isCancelled {
            await refresh()
            let read = ContinuousClock.now
            repeat {
                try? await Task.sleep(for: .seconds(1))
            } while !Task.isCancelled && read.duration(to: .now) < .seconds(isMoving ? 5 : 30)
        }
    }

    /// Describe the pictures kept before the model was chosen as well.
    func includeExisting() async {
        await startDescribing { try await $0.setDescribeExistingImages(true) }
        await refresh()
    }

    func describeAgain() async {
        await startDescribing { descriptions = try await $0.describeImagesAgain() }
    }

    func retryFailed() async {
        await startDescribing { descriptions = try await $0.retryFailedImages() }
    }

    func readImagesAgain() async {
        guard !readingAgain else { return }
        readingAgain = true
        defer { readingAgain = false }
        readingAgainFailure = nil
        readingAgainFailure = await problem { try await $0.readImagesAgain() }
        await refresh()
    }

    func deleteCopies(_ sourceId: String) async {
        guard deletingCopies.insert(sourceId).inserted else { return }
        defer { deletingCopies.remove(sourceId) }
        copiesFailures[sourceId] = nil
        copiesFailures[sourceId] = await problem { try await $0.deletePictureCopies(sourceId: sourceId) }
        await refresh()
    }

    func includeOlder(_ sourceId: String) async {
        await ask(sourceId) { try await $0.resyncSource(sourceId: sourceId, content: .pictures) }
    }

    func stopOlder(_ sourceId: String) async {
        await ask(sourceId) { try await $0.stopContentPass(sourceId: sourceId, content: .pictures) }
    }

    private func ask(_ sourceId: String, _ request: (AdminClient) async throws -> Void) async {
        guard asking.insert(sourceId).inserted else { return }
        defer { asking.remove(sourceId) }
        olderFailures[sourceId] = nil
        olderFailures[sourceId] = await problem(with: request)
        await refresh()
    }

    private func startDescribing(_ request: (AdminClient) async throws -> Void) async {
        startingDescriptions = true
        defer { startingDescriptions = false }
        failure = nil
        failure = await problem(with: request)
    }

    /// Why `request` did not happen; nil when it did.
    private func problem(with request: (AdminClient) async throws -> Void) async -> String? {
        do {
            guard let client = client() else { throw URLError(.cannotConnectToHost) }
            try await request(client)
            return nil
        } catch SourceResyncError.notOffered {
            return String(localized: "This could not be started. Try again.")
        } catch {
            return deviceGatewayMessage(error)
        }
    }
}
