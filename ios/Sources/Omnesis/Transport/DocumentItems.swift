// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a source states about one item of a document. A flag this build does
/// not know is left out when decoding.
public enum DocumentItemFlag: String, Sendable, CaseIterable {
    case fromSelf
    case mentionsSelf
    case repliesToSelf
    case automated
    case edited
    case system
}

/// Who wrote an item: the source's own name for them, and the person the
/// gateway resolved that handle to, when it resolved to one.
public struct DocumentItemAuthor: Decodable, Hashable, Sendable {
    public let name: String?
    public let personId: String?
    public let personName: String?
    public let isSelf: Bool
    public let isAgent: Bool

    enum CodingKeys: String, CodingKey {
        case name, personId, personName, isSelf, kind
    }

    public init(
        name: String? = nil,
        personId: String? = nil,
        personName: String? = nil,
        isSelf: Bool = false,
        isAgent: Bool = false
    ) {
        self.name = name
        self.personId = personId
        self.personName = personName
        self.isSelf = isSelf
        self.isAgent = isAgent
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = container.lenient(String.self, forKey: .name)
        personId = container.lenient(String.self, forKey: .personId)
        personName = container.lenient(String.self, forKey: .personName)
        isSelf = container.lenient(Bool.self, forKey: .isSelf) ?? false
        isAgent = container.lenient(String.self, forKey: .kind) == "agent"
    }

    /// The name the author goes by: the source's own, else the resolved person's.
    public var displayName: String? {
        [name, personName].compactMap { $0 }.first { !$0.isEmpty }
    }
}

/// What an item answers. `documentId` names the document that holds the
/// parent when that is another document this device may read.
public struct DocumentItemParent: Decodable, Hashable, Sendable {
    public let id: String
    public let documentId: String?
    public let title: String?
    public let at: Date?
    /// Who wrote the parent, as its source names them. Nil when the gateway
    /// could not read the parent, and on gateways that do not serve it.
    public let authorName: String?

    enum CodingKeys: String, CodingKey {
        case id, documentId, title, at, authorName
    }

    public init(id: String, documentId: String? = nil, title: String? = nil, at: Date? = nil, authorName: String? = nil) {
        self.id = id
        self.documentId = documentId
        self.title = title
        self.at = at
        self.authorName = authorName
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        documentId = container.lenient(String.self, forKey: .documentId)
        title = container.lenient(String.self, forKey: .title)
        at = container.lenient(String.self, forKey: .at).flatMap(DocumentItem.instant(fromISO:))
        authorName = container.lenient(String.self, forKey: .authorName).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// One item of a document — a message, a note, a turn, a call — as
/// `GET /documents/:id` serves it. `start`, `end` and `textRange` count
/// UTF-16 code units into the same response's `content`.
public struct DocumentItem: Decodable, Identifiable, Hashable, Sendable {
    public let id: String
    public let at: Date
    /// Everything the body shows for the item.
    public let start: Int
    public let end: Int
    /// The author's own words inside `start ..< end`. Nil for an item without
    /// words, and when the served pair is incomplete or reversed.
    public let textRange: Range<Int>?
    /// The words are the transcript of a recording, such as a voice note.
    public let isTranscribed: Bool
    public let flags: Set<DocumentItemFlag>
    public let author: DocumentItemAuthor?
    public let parent: DocumentItemParent?

    enum CodingKeys: String, CodingKey {
        case id, at, start, end, textStart, textEnd, transcribed, flags, author, parent
    }

    public init(
        id: String,
        at: Date,
        start: Int,
        end: Int,
        textRange: Range<Int>? = nil,
        isTranscribed: Bool = false,
        flags: Set<DocumentItemFlag> = [],
        author: DocumentItemAuthor? = nil,
        parent: DocumentItemParent? = nil
    ) {
        self.id = id
        self.at = at
        self.start = start
        self.end = end
        self.textRange = textRange
        self.isTranscribed = isTranscribed
        self.flags = flags
        self.author = author
        self.parent = parent
    }

    /// An item needs its id, time and range; everything else is optional and
    /// a field of the wrong shape reads as absent.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        let stamp = try container.decode(String.self, forKey: .at)
        guard let instant = Self.instant(fromISO: stamp) else {
            throw DecodingError.dataCorruptedError(forKey: .at, in: container, debugDescription: "not an ISO 8601 instant")
        }
        at = instant
        start = try container.decode(Int.self, forKey: .start)
        end = try container.decode(Int.self, forKey: .end)
        if let textStart = container.lenient(Int.self, forKey: .textStart),
           let textEnd = container.lenient(Int.self, forKey: .textEnd),
           textStart <= textEnd {
            textRange = textStart ..< textEnd
        } else {
            textRange = nil
        }
        isTranscribed = container.lenient(Bool.self, forKey: .transcribed) ?? false
        let names = container.lenient([LenientElement<String>].self, forKey: .flags) ?? []
        flags = Set(names.compactMap { $0.value.flatMap(DocumentItemFlag.init(rawValue:)) })
        author = container.lenient(DocumentItemAuthor.self, forKey: .author)
        parent = container.lenient(DocumentItemParent.self, forKey: .parent)
    }

    /// Parses the gateway's ISO 8601 instants, with or without fractional seconds.
    static func instant(fromISO text: String) -> Date? {
        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
        return try? Date.ISO8601FormatStyle().parse(text)
    }
}

/// A document's place among the parts of a whole that its source split.
public struct DocumentContinuation: Decodable, Hashable, Sendable {
    public struct Part: Decodable, Hashable, Sendable {
        public let id: String
        public let part: Int

        public init(id: String, part: Int) {
            self.id = id
            self.part = part
        }
    }

    public let part: Int
    public let parts: Int
    /// Every part this device may read, in order, this one included.
    public let documents: [Part]

    enum CodingKeys: String, CodingKey {
        case part, parts, documents
    }

    public init(part: Int, parts: Int, documents: [Part]) {
        self.part = part
        self.parts = parts
        self.documents = documents
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        part = try container.decode(Int.self, forKey: .part)
        parts = try container.decode(Int.self, forKey: .parts)
        documents = (container.lenient([LenientElement<Part>].self, forKey: .documents) ?? [])
            .compactMap(\.value)
            .sorted { $0.part < $1.part }
    }

    /// The readable document holding the part before this one.
    public var previous: Part? {
        documents.first { $0.part == part - 1 }
    }

    /// The readable document holding the part after this one.
    public var next: Part? {
        documents.first { $0.part == part + 1 }
    }
}

/// Where a document screen opens: the document, and optionally the item to
/// scroll to and highlight.
public struct DocumentRoute: Hashable, Identifiable, Sendable {
    public let documentId: String
    public let itemId: String?
    public let title: String?

    public init(documentId: String, itemId: String? = nil, title: String? = nil) {
        self.documentId = documentId
        self.itemId = itemId
        self.title = title
    }

    public var id: String {
        itemId.map { "\(documentId)#\($0)" } ?? documentId
    }
}

extension KeyedDecodingContainer {
    /// Decodes `key`, reading a missing, null or wrongly typed value as absent.
    func lenient<Value: Decodable>(_ type: Value.Type, forKey key: Key) -> Value? {
        try? decodeIfPresent(type, forKey: key)
    }

    /// The items of a document, or nil when the field is absent or not a list.
    /// An element that cannot be read is left out without failing the others.
    func decodeDocumentItems(forKey key: Key) -> [DocumentItem]? {
        lenient([LenientElement<DocumentItem>].self, forKey: key)?.compactMap(\.value)
    }
}

/// Decodes one element without failing the list it sits in.
struct LenientElement<Value: Decodable>: Decodable {
    let value: Value?

    init(from decoder: Decoder) throws {
        value = try? Value(from: decoder)
    }
}
