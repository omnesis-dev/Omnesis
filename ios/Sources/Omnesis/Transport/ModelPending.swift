// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The work waiting for one model that enriches the library, as
/// `GET /admin/models/pending` reports it, in the words the iPhone and Mac apps
/// share.
public struct ModelPending: Decodable, Equatable, Sendable {
    public enum State: String, Sendable {
        /// No model is chosen.
        case off
        /// Nothing waits.
        case idle
        case working
        /// Work waits, and the model cannot run now.
        case paused
    }

    public enum Unit: String, Sendable {
        case document, picture, recording, file
        /// Something this build has no word for.
        case item
    }

    static let ocrRole = "ocr"

    /// The roles whose waiting work the apps show.
    static let roles: Set<String> = ["embedder", "image-embedder", "image-captioner", "transcriber", ocrRole]

    public let role: String
    public let state: State
    public let pending: Int
    public let unit: Unit
    /// Everything the model goes through, done or not; nil where that is not known.
    public let total: Int?

    public init(role: String, state: State, pending: Int = 0, unit: Unit, total: Int? = nil) {
        self.role = role
        self.pending = max(0, pending)
        // A model with nothing left has nothing to be at, or to wait with.
        self.state = self.pending == 0 && state != .off ? .idle : state
        self.unit = unit
        self.total = total.flatMap { $0 > 0 ? $0 : nil }
    }

    private enum CodingKeys: String, CodingKey { case role, state, pending, unit, total }

    /// A state this build does not know claims nothing about the work, so it
    /// reads as `idle`.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            role: values.decode(String.self, forKey: .role),
            state: State(rawValue: values.decode(String.self, forKey: .state)) ?? .idle,
            pending: values.decode(Int.self, forKey: .pending),
            unit: values.lenient(String.self, forKey: .unit).flatMap(Unit.init) ?? .item,
            total: values.lenient(Int.self, forKey: .total)
        )
    }

    /// Whether anything waits, with or without a model to do it.
    public var hasWork: Bool {
        pending > 0 && state != .idle
    }

    /// How much is done, from 0 to 1; nil unless there is a total to go through.
    public var fraction: Double? {
        guard let total, state == .working || state == .paused else { return nil }
        return Double(done(of: total)) / Double(total)
    }

    private func done(of total: Int) -> Int {
        min(max(total - pending, 0), total)
    }

    // MARK: Words

    /// What the list of models says; nil where the row reads as it does without it.
    public var listLine: String? {
        hasWork ? headline : nil
    }

    /// What the model's own page leads with; nil when there is nothing to say.
    public var headline: String? {
        switch state {
        case .off: pending > 0 ? waitingForModel : nil
        case .idle: String(localized: "Nothing waiting")
        case .working, .paused: waiting
        }
    }

    /// "96,760 of 98,000 done"
    public var progress: String? {
        guard fraction != nil, let total else { return nil }
        return String(localized: "\(done(of: total).formatted()) of \(total.formatted()) done")
    }

    public var pausedNote: String? {
        state == .paused ? String(localized: "Work continues when the model is available again.") : nil
    }

    /// Said on the page of the role whose work is not queued anywhere.
    public var countNote: String? {
        guard role == Self.ocrRole, state != .off else { return nil }
        return String(localized: """
        Files are read while each source syncs. Files in items a source has not reached yet are not counted.
        """)
    }

    private var waiting: String {
        let count = pending.formatted()
        return switch unit {
        case .document where pending == 1: String(localized: "1 document waiting")
        case .document: String(localized: "\(count) documents waiting")
        case .picture where pending == 1: String(localized: "1 picture waiting")
        case .picture: String(localized: "\(count) pictures waiting")
        case .recording where pending == 1: String(localized: "1 recording waiting")
        case .recording: String(localized: "\(count) recordings waiting")
        case .file where pending == 1: String(localized: "1 file waiting")
        case .file: String(localized: "\(count) files waiting")
        case .item where pending == 1: String(localized: "1 item waiting")
        case .item: String(localized: "\(count) items waiting")
        }
    }

    private var waitingForModel: String {
        let count = pending.formatted()
        return switch unit {
        case .document where pending == 1: String(localized: "1 document waiting for a model")
        case .document: String(localized: "\(count) documents waiting for a model")
        case .picture where pending == 1: String(localized: "1 picture waiting for a model")
        case .picture: String(localized: "\(count) pictures waiting for a model")
        case .recording where pending == 1: String(localized: "1 recording waiting for a model")
        case .recording: String(localized: "\(count) recordings waiting for a model")
        case .file where pending == 1: String(localized: "1 file waiting for a model")
        case .file: String(localized: "\(count) files waiting for a model")
        case .item where pending == 1: String(localized: "1 item waiting for a model")
        case .item: String(localized: "\(count) items waiting for a model")
        }
    }
}

extension AdminClient {
    /// GET `/admin/models/pending`. Only for a gateway that advertises
    /// `modelPending`.
    public func modelPending() async throws -> [ModelPending] {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/models/pending", body: nil)
        return try decodeOrThrow(ModelPendingReply.self, from: data).roles
    }
}

private struct ModelPendingReply: Decodable {
    let roles: [ModelPending]

    private enum CodingKeys: String, CodingKey { case roles }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        roles = values.readableList(ModelPending.self, .roles).filter { ModelPending.roles.contains($0.role) }
    }
}
