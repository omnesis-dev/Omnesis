// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The work waiting for each model, kept current while a page of models shows
/// it. Empty for a gateway that does not report it, whose pages then read as
/// they do without it.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
public final class ModelPendingFeed {
    public private(set) var roles: [ModelPending]

    /// The connection `roles` came from.
    @ObservationIgnored private var source: ObjectIdentifier?
    @ObservationIgnored private var read: (@MainActor () async throws -> [ModelPending])?
    @ObservationIgnored private var lastRead: ContinuousClock.Instant?
    /// Reads are numbered, so that a slow one never replaces a later one's answer.
    @ObservationIgnored private var asked = 0
    @ObservationIgnored private var answered = 0
    @ObservationIgnored private var pictures = PictureStates()

    public init(roles: [ModelPending] = []) {
        self.roles = roles
    }

    public func pending(_ role: String) -> ModelPending? {
        roles.first { $0.role == role }
    }

    /// How often to read: often while a model is at work.
    var interval: Duration {
        roles.contains { $0.state == .working } ? .seconds(3) : .seconds(30)
    }

    /// Read again now. What cannot be read keeps what was last read.
    public func refresh() async {
        guard let read else { return }
        let from = source
        asked += 1
        let number = asked
        lastRead = .now
        guard let answer = try? await read(), from == source, number > answered, !Task.isCancelled else { return }
        answered = number
        roles = answer
    }

    /// What the models that read pictures are doing, as their own status says.
    public struct PictureStates: Hashable, Sendable {
        let search: ImageSearchStatus.State?
        let descriptions: ImageCaptionsStatus.State?

        public init(search: ImageSearchStatus? = nil, descriptions: ImageCaptionsStatus? = nil) {
            self.search = search?.state
            self.descriptions = descriptions?.state
        }
    }

    /// Read again as soon as a model that reads pictures starts, stops or is
    /// done, so that its page never waits for the next read to agree with it.
    public func note(_ states: PictureStates) async {
        let before = pictures
        pictures = states
        guard before.search != nil && before.search != states.search
            || before.descriptions != nil && before.descriptions != states.descriptions
        else { return }
        await refresh()
    }

    /// Keep the numbers current until the task ends. `source` is the connection
    /// `read` asks. Two pages that follow at once share each read.
    public func follow(
        source: ObjectIdentifier?,
        capabilities: GatewayCapabilities?,
        read: @escaping @MainActor () async throws -> [ModelPending]
    ) async {
        let supported = source != nil && capabilities?.supportsModelPending == true
        if !supported || self.source != source {
            roles = []
            lastRead = nil
        }
        self.source = supported ? source : nil
        self.read = supported ? read : nil
        guard supported else { return }
        while !Task.isCancelled, self.source == source {
            if lastRead.map({ $0.duration(to: .now) >= interval }) ?? true { await refresh() }
            try? await Task.sleep(for: .seconds(1))
        }
    }
}
