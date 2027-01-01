// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a model wrote about the picture a document is. It is the model's
/// reading, never part of the document's own text.
public struct DocumentCaption: Decodable, Hashable, Sendable {
    public let text: String
    public let model: String
    public let createdAt: String?

    public init(text: String, model: String, createdAt: String? = nil) {
        self.text = text
        self.model = model
        self.createdAt = createdAt
    }

    private enum CodingKeys: String, CodingKey { case text, model, createdAt }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        text = try values.decode(String.self, forKey: .text)
        model = values.lenient(String.self, forKey: .model) ?? ""
        createdAt = values.lenient(String.self, forKey: .createdAt)
    }

    /// Who wrote it, and how far to trust it.
    public var attribution: String {
        model.isEmpty
            ? String(localized: "Written by AI. It can be wrong.")
            : String(localized: "Written by AI (\(model)). It can be wrong.")
    }
}

extension KeyedDecodingContainer {
    /// The optional `caption` block: absent from an older gateway and from a
    /// document nothing described, and nil rather than a failed document when
    /// it cannot be read or says nothing.
    func decodeDocumentCaption(forKey key: Key) -> DocumentCaption? {
        guard let caption = lenient(DocumentCaption.self, forKey: key) else { return nil }
        return caption.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : caption
    }
}

/// Image descriptions on the gateway, as `GET /status` and
/// `GET /admin/image-captions` report them. A gateway that cannot write them
/// reports nothing, so the block's presence says the feature is there.
public struct ImageCaptionsStatus: Decodable, Equatable, Sendable {
    public enum State: String, Sendable {
        /// No model is chosen.
        case off
        /// The model still has pictures to describe.
        case describing
        case ready
        /// A model is chosen but cannot be reached, or refused.
        case unavailable
    }

    public let state: State
    public let described: Int
    /// The pictures that can be described.
    public let images: Int
    /// The pictures the model had nothing to say about: read, and not waiting.
    public let nothing: Int
    public let reason: String?
    /// Names `reason` when it is one the app says in its own words (`plainReason`).
    public let reasonCode: String?
    /// The pictures still to describe.
    public let waiting: Int
    public let failed: Int
    /// The fields below come from `GET /admin/image-captions` alone.
    public let model: String?
    /// Host name of the service the pictures go to, when they leave the gateway.
    public let recipient: String?
    public let describeExisting: Bool?
    /// Those of `waiting` being described again. What was written about them
    /// before serves until its successor is there.
    public let again: Int
    /// Whether the gateway can retry the failed pictures alone. One that cannot
    /// would describe every picture again.
    public let retriesFailed: Bool
    /// The ids of the sources the pictures come from, largest first; empty from
    /// a gateway that does not list them.
    public let sources: [String]

    public init(
        state: State,
        described: Int = 0,
        images: Int = 0,
        nothing: Int = 0,
        reason: String? = nil,
        reasonCode: String? = nil,
        model: String? = nil,
        recipient: String? = nil,
        describeExisting: Bool? = nil,
        waiting: Int = 0,
        again: Int = 0,
        failed: Int = 0,
        retriesFailed: Bool = false,
        sources: [String] = []
    ) {
        self.state = state
        self.described = described
        self.images = images
        self.nothing = nothing
        self.reason = reason
        self.reasonCode = reasonCode
        self.model = model
        self.recipient = recipient
        self.describeExisting = describeExisting
        self.waiting = waiting
        self.again = again
        self.failed = failed
        self.retriesFailed = retriesFailed
        self.sources = sources
    }

    private enum CodingKeys: String, CodingKey {
        case state, described, images, nothing, reason, reasonCode, model, recipient, describeExisting, waiting, again, failed
        case retriesFailed, sources
    }

    /// A state this build does not know reads as `unavailable`: the feature is
    /// there, and nothing is claimed about its progress.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        state = try State(rawValue: values.decode(String.self, forKey: .state)) ?? .unavailable
        described = values.lenient(Int.self, forKey: .described) ?? 0
        images = values.lenient(Int.self, forKey: .images) ?? 0
        nothing = values.lenient(Int.self, forKey: .nothing) ?? 0
        reason = values.lenient(String.self, forKey: .reason)
        reasonCode = values.lenient(String.self, forKey: .reasonCode)
        model = values.lenient(String.self, forKey: .model)
        recipient = values.lenient(String.self, forKey: .recipient)
        describeExisting = values.lenient(Bool.self, forKey: .describeExisting)
        waiting = values.lenient(Int.self, forKey: .waiting) ?? 0
        again = values.lenient(Int.self, forKey: .again) ?? 0
        failed = values.lenient(Int.self, forKey: .failed) ?? 0
        retriesFailed = values.lenient(Bool.self, forKey: .retriesFailed) ?? false
        sources = values.lenient([String].self, forKey: .sources) ?? []
    }

    /// Whether describing every picture again can be asked for: only once the
    /// model answered for all of them.
    public var canDescribeAgain: Bool {
        state == .ready && images > 0
    }

    /// Whether the pictures the model failed on can be tried again on their own.
    public var canRetryFailed: Bool {
        state == .ready && failed > 0 && retriesFailed
    }

    /// Who else receives the pictures, or nil when they stay on the gateway's
    /// machine.
    public var recipientLine: String? {
        guard let recipient, let model else { return nil }
        return String(localized: "Your gateway sends the small copies to \(recipient), which runs \(model).")
    }

    /// This summary from `GET /status`, or the fuller reading of the same work
    /// when one is at hand: only that one tells pictures being described again
    /// from pictures without a description.
    func detailed(by detail: ImageCaptionsStatus?) -> ImageCaptionsStatus {
        guard state == .describing, let detail, detail.state == .describing else { return self }
        return detail
    }

    /// The pictures the model answered or failed on.
    var done: Int {
        described + nothing + failed
    }

    /// The pictures the model is asked about. While only new pictures are
    /// described, the others are left out.
    var total: Int {
        waiting > 0 ? done + waiting : images
    }

    /// How much of the work is done, from 0 to 1.
    public var fraction: Double {
        total > 0 ? min(1, Double(done) / Double(total)) : 0
    }

    /// The one line that says how far the descriptions have got.
    public var summary: String {
        switch state {
        case .off:
            guard images > 0 else { return String(localized: "No small copies yet. New pictures get one as they sync.") }
            return PictureCopy.existingPictures(images) + " "
                + String(localized: "You choose whether they are described too when you choose a model.")
        case .describing where again > 0:
            return String(localized: "Describing again: \(done.formatted()) of \(total.formatted()) done")
        case .describing:
            return String(localized: "\(described.formatted()) of \(total.formatted()) pictures described")
        case .ready:
            guard images > 0 else { return String(localized: "No small copies yet. New pictures get one as they sync.") }
            return PictureCopy.described(described)
        case .unavailable where saysWhatToDo:
            return String(localized: "Pictures can't be described right now.")
        case .unavailable:
            return String(localized: """
            Pictures can't be described right now. Your gateway will try again by itself.
            """)
        }
    }
}
