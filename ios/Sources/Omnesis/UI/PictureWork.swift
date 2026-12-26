// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The gateway's work on the pictures it keeps, as the model pages of image
/// search and image descriptions show it: how far describing them has got, and
/// which sources can fetch their pictures from before copies were kept.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class PictureWork {
    /// Nil until the gateway answered, and from one that cannot describe
    /// pictures.
    private(set) var descriptions: ImageCaptionsStatus?
    /// Nil until the gateway answered, and from one that does not list them.
    private(set) var older: [OlderPictures]?
    /// The sources whose button was just pressed.
    private(set) var asking: Set<String> = []
    private(set) var startingDescriptions = false
    /// Why the last thing asked for did not happen.
    private(set) var failure: String?

    @ObservationIgnored private let client: @MainActor () -> AdminClient?

    init(client: @escaping @MainActor () -> AdminClient?) {
        self.client = client
    }

    #if DEBUG
    /// Preview/snapshot seam: the gateway's answers, already read.
    init(descriptions: ImageCaptionsStatus? = nil, older: [OlderPictures]? = nil, failure: String? = nil) {
        client = { nil }
        self.descriptions = descriptions
        self.older = older
        self.failure = failure
    }
    #endif

    /// Whether the numbers are still changing.
    var isMoving: Bool {
        descriptions?.state == .describing || older?.contains { $0.state.underway } == true
    }

    /// Read both again. What cannot be read keeps what was last read of it.
    func refresh() async {
        guard let client = client() else { return }
        if let answer = try? await client.imageCaptions() { descriptions = answer }
        if let answer = try? await client.olderPictures() { older = answer }
    }

    /// Keep the numbers current while a page shows them.
    func follow() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: .seconds(isMoving ? 5 : 30))
        }
    }

    /// Whether the model chosen next also describes the pictures kept before it.
    func setDescribeExisting(_ describe: Bool) async throws {
        guard let client = client() else { throw URLError(.cannotConnectToHost) }
        try await client.setDescribeExistingImages(describe)
    }

    /// Describe the pictures kept before the model was chosen as well.
    func includeExisting() async {
        startingDescriptions = true
        defer { startingDescriptions = false }
        await attempt { try await $0.setDescribeExistingImages(true) }
        await refresh()
    }

    func describeAgain() async {
        startingDescriptions = true
        defer { startingDescriptions = false }
        await attempt { descriptions = try await $0.describeImagesAgain() }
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
        await attempt(request)
        await refresh()
    }

    private func attempt(_ request: (AdminClient) async throws -> Void) async {
        failure = nil
        do {
            guard let client = client() else { throw URLError(.cannotConnectToHost) }
            try await request(client)
        } catch SourceResyncError.notOffered {
            failure = String(localized: "This could not be started. Try again.")
        } catch {
            failure = deviceGatewayMessage(error)
        }
    }
}
