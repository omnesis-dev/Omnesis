// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One kind of content a source can fetch again on its own.
public enum ResyncContent: String, CaseIterable, Hashable, Sendable {
    case pictures
    case pdfs
}

/// What the source declares that fetching a content again costs or can miss.
public enum ResyncContentNote: String, Sendable {
    case wholeSource = "whole-source"
    case mayMissExpired = "may-miss-expired"
    case mayMissInline = "may-miss-inline"
    case mayMissCloudOnly = "may-miss-cloud-only"
}

/// A kind of content the source's listing offers to fetch again.
public struct ResyncContentOffer: Decodable, Hashable, Sendable {
    public let content: ResyncContent
    /// Whether the source can fetch this content alone. When it cannot, the
    /// whole source is read again to find it.
    public let narrow: Bool
    public let note: ResyncContentNote?

    public init(content: ResyncContent, narrow: Bool, note: ResyncContentNote? = nil) {
        self.content = content
        self.narrow = narrow
        self.note = note
    }

    private enum CodingKeys: String, CodingKey { case content, narrow, note }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        content = try values.decodeKnown(ResyncContent.self, forKey: .content)
        // Unsaid, the slow reading is the one to warn about.
        narrow = values.lenient(Bool.self, forKey: .narrow) ?? false
        note = values.lenient(String.self, forKey: .note).flatMap(ResyncContentNote.init)
    }
}

/// How far fetching a source's older pictures has got.
public enum ContentPassState: String, Hashable, Sendable {
    /// Not asked for yet.
    case offered
    /// Asked for; the device that reads the source has not started.
    case waiting
    case running
    case done
    case failed

    /// Still to finish, so its numbers keep moving.
    public var underway: Bool {
        self == .waiting || self == .running
    }
}

/// One source on the "Older pictures" list of `GET /admin/image-search`.
public struct OlderPictures: Decodable, Hashable, Sendable, Identifiable {
    public let sourceId: String
    public let narrow: Bool
    public let state: ContentPassState
    public let seen: Int
    public let added: Int
    /// The pictures that could not be fetched.
    public let failed: Int
    /// Those of `failed` that no later pass can fetch either.
    public let gone: Int
    /// The source is paused, so a pass that is underway waits for it.
    public let paused: Bool
    public let note: ResyncContentNote?
    /// Why a pass that failed stopped, from a gateway that says so.
    public let reason: String?

    public var id: String {
        sourceId
    }

    /// The pictures another try may still fetch.
    public var retryable: Int {
        max(0, failed - gone)
    }

    /// Whether finding the pictures means reading the whole source again.
    public var readsWholeSource: Bool {
        !narrow || note == .wholeSource
    }

    /// Whether the gateway takes a stop: a source read again as a whole goes
    /// on to the end.
    public var canStop: Bool {
        state.underway && narrow
    }

    public init(
        sourceId: String,
        narrow: Bool,
        state: ContentPassState,
        seen: Int = 0,
        added: Int = 0,
        failed: Int = 0,
        gone: Int = 0,
        paused: Bool = false,
        note: ResyncContentNote? = nil,
        reason: String? = nil
    ) {
        self.sourceId = sourceId
        self.narrow = narrow
        self.state = state
        self.seen = seen
        self.added = added
        self.failed = failed
        self.gone = gone
        self.paused = paused
        self.note = note
        self.reason = reason
    }

    private enum CodingKeys: String, CodingKey { case sourceId, narrow, state, seen, added, failed, gone, paused, note, reason }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sourceId = try values.decode(String.self, forKey: .sourceId)
        narrow = values.lenient(Bool.self, forKey: .narrow) ?? false
        state = try values.decodeKnown(ContentPassState.self, forKey: .state)
        seen = values.lenient(Int.self, forKey: .seen) ?? 0
        added = values.lenient(Int.self, forKey: .added) ?? 0
        failed = values.lenient(Int.self, forKey: .failed) ?? 0
        gone = values.lenient(Int.self, forKey: .gone) ?? 0
        paused = values.lenient(Bool.self, forKey: .paused) ?? false
        note = values.lenient(String.self, forKey: .note).flatMap(ResyncContentNote.init)
        reason = values.lenient(String.self, forKey: .reason).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// One entry of a source listing's `contentPasses`: how far reading that
/// content again has got, over all the devices that read the source.
public struct SourceContentPass: Decodable, Hashable, Sendable {
    public let content: ResyncContent
    public let state: ContentPassState
    public let seen: Int
    public let added: Int
    public let failed: Int
    /// Those of `failed` that no later pass can read either.
    public let gone: Int
    /// Why a pass that failed stopped, from a gateway that says so.
    public let reason: String?
    /// A re-read of the whole source carries it, which goes on to its end.
    public let whole: Bool

    public init(
        content: ResyncContent,
        state: ContentPassState,
        seen: Int = 0,
        added: Int = 0,
        failed: Int = 0,
        gone: Int = 0,
        reason: String? = nil,
        whole: Bool = false
    ) {
        self.content = content
        self.state = state
        self.seen = seen
        self.added = added
        self.failed = failed
        self.gone = gone
        self.reason = reason
        self.whole = whole
    }

    private enum CodingKeys: String, CodingKey { case content, state, seen, added, failed, gone, reason, whole }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        content = try values.decodeKnown(ResyncContent.self, forKey: .content)
        state = try values.decodeKnown(ContentPassState.self, forKey: .state)
        seen = values.lenient(Int.self, forKey: .seen) ?? 0
        added = values.lenient(Int.self, forKey: .added) ?? 0
        failed = values.lenient(Int.self, forKey: .failed) ?? 0
        gone = values.lenient(Int.self, forKey: .gone) ?? 0
        reason = values.lenient(String.self, forKey: .reason).flatMap { $0.isEmpty ? nil : $0 }
        whole = values.lenient(Bool.self, forKey: .whole) ?? false
    }

    /// What another try may still read.
    public var retryable: Int {
        max(0, failed - gone)
    }

    /// Whether the owner sees it on the source's page: under way, or stopped
    /// before its end.
    public var isOpen: Bool {
        state.underway || state == .failed
    }

    /// Whether the gateway takes a stop.
    public var canStop: Bool {
        state.underway && !whole
    }
}

extension KeyedDecodingContainer {
    fileprivate func decodeKnown<T: RawRepresentable>(_: T.Type, forKey key: Key) throws -> T where T.RawValue == String {
        guard let value = try T(rawValue: decode(String.self, forKey: key)) else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "Unknown value")
        }
        return value
    }
}
