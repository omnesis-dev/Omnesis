// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Image search on the gateway, as `GET /status` and `GET /admin/image-search`
/// report it: which model reads the small copies, and how many of them it has
/// read. A gateway that cannot keep image search reports nothing at all, so
/// the block's presence is what says the feature is there.
public struct ImageSearchStatus: Decodable, Equatable, Sendable {
    public enum State: String, Sendable {
        /// No image search model is chosen.
        case off
        /// The model is still reading copies.
        case indexing
        case ready
        /// A model is chosen but cannot be reached, or refused.
        case unavailable
    }

    public let state: State
    public let model: String?
    /// The copies leave the gateway to reach the model.
    public let remote: Bool
    /// Host name of the service they go to, when the gateway says it.
    public let recipient: String?
    /// Small copies the gateway keeps, across every source.
    public let images: Int
    /// The copies that can be searched.
    public let embedded: Int
    /// The copies the model could not read.
    public let failed: Int
    public let bytes: Int64
    public let reason: String?
    /// Names `reason` when it is one the app says in its own words (`plainReason`).
    public let reasonCode: String?
    /// Searches still answer from the previous model while the new one reads.
    public let servingPrevious: Bool

    public init(
        state: State,
        model: String? = nil,
        remote: Bool = false,
        recipient: String? = nil,
        images: Int = 0,
        embedded: Int = 0,
        failed: Int = 0,
        bytes: Int64 = 0,
        reason: String? = nil,
        reasonCode: String? = nil,
        servingPrevious: Bool = false
    ) {
        self.state = state
        self.model = model
        self.remote = remote
        self.recipient = recipient
        self.images = images
        self.embedded = embedded
        self.failed = failed
        self.bytes = bytes
        self.reason = reason
        self.reasonCode = reasonCode
        self.servingPrevious = servingPrevious
    }

    private enum CodingKeys: String, CodingKey {
        case state, model, remote, recipient, images, embedded, failed, bytes, reason, reasonCode, servingPrevious
    }

    /// A state this build does not know reads as `unavailable`: the feature is
    /// there, and nothing is claimed about searching with it.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        state = try State(rawValue: values.decode(String.self, forKey: .state)) ?? .unavailable
        model = try values.decodeIfPresent(String.self, forKey: .model)
        remote = try values.decodeIfPresent(Bool.self, forKey: .remote) ?? false
        recipient = try values.decodeIfPresent(String.self, forKey: .recipient)
        images = try values.decodeIfPresent(Int.self, forKey: .images) ?? 0
        embedded = try values.decodeIfPresent(Int.self, forKey: .embedded) ?? 0
        failed = try values.decodeIfPresent(Int.self, forKey: .failed) ?? 0
        bytes = try values.decodeIfPresent(Int64.self, forKey: .bytes) ?? 0
        reason = try values.decodeIfPresent(String.self, forKey: .reason)
        reasonCode = try values.decodeIfPresent(String.self, forKey: .reasonCode)
        servingPrevious = try values.decodeIfPresent(Bool.self, forKey: .servingPrevious) ?? false
    }

    /// Whether there is anything the model could read once more.
    var canReadAgain: Bool {
        images > 0 && (state == .indexing || state == .ready)
    }

    /// Who else receives the small copies, or nil when they stay on the
    /// gateway's machine.
    public var recipientLine: String? {
        guard remote, let model else { return nil }
        guard let recipient else {
            return String(localized: "Your gateway sends the small copies to \(model) to make them searchable.")
        }
        return String(localized: "Your gateway sends the small copies to \(recipient), which runs \(model).")
    }

    /// The one line that says how far image search has got.
    public var summary: String {
        switch state {
        case .off:
            String(localized: "Small copies are being kept. Choose an image search model in Settings, Models to search them.")
        case .indexing:
            String(localized: "\(embedded.formatted()) of \(images.formatted()) pictures searchable on your gateway, from all sources")
        case .ready:
            String(localized: "\(embedded.formatted()) pictures searchable on your gateway, from all sources")
        case .unavailable:
            reason ?? String(localized: "Image search is not working right now.")
        }
    }
}

extension SearchClient {
    /// The most picture matches the gateway counts, so all of them fit one page.
    static let mostImageMatches = 50
}

extension SearchResponse {
    /// The number of matching pictures, when the part of the list read at a
    /// glance shows fewer of them.
    var imageMatchesToOffer: Int? {
        let shown = results.prefix(10).filter(\.imageMatch).count
        guard let imageMatches, imageMatches > shown else { return nil }
        return imageMatches
    }
}
