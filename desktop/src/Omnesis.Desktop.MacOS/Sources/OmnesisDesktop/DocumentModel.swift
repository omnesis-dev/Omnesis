// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// Everything the reader shows about one document, loaded together: the document, who is on it,
/// its files, what Omnesis found in it, and how it connects to the rest of the library.
struct DesktopDocumentContent {
    let document: DocumentDetail
    let itemLayout: DocumentBodyLayout?
    var people: [PersonMention] = []
    var attachments: [DocumentAttachment] = []
    /// The computer the document was collected on, by name, and its id.
    var deviceName: String?
    var streamId: String?
    var dates: [DesktopExtractedDate] = []
    var annotations: [Annotation] = []
    var annotationsPage: PageInfo?
    var outbound: [OutboundRef] = []
    var outboundPage: PageInfo?
    var inbound: [InboundRef] = []
    var inboundPage: PageInfo?
    var similar: [NearDupEdge] = []
    var similarCursor: String?
    /// The analytics rows that describe the same thing as this document.
    var boundRows: [GraphVertex] = []
    /// The library takes developer notes about what it shows.
    var developer = false

    init(document: DocumentDetail, people: [PersonMention] = [], attachments: [DocumentAttachment] = []) {
        self.document = document
        self.people = people
        self.attachments = attachments
        itemLayout = DocumentBodyLayout.make(content: document.content, items: document.items)
    }

    init(record: DesktopDocumentRecord) {
        self.init(document: record.document)
        deviceName = record.deviceName
        streamId = record.streamId
    }

    var facts: DesktopDocumentFacts { DesktopDocumentFacts(document) }

    /// Takes `list` as `other` has it, leaving every other list as it is.
    mutating func adopt(_ list: DesktopDocumentPagedList, from other: DesktopDocumentContent) {
        switch list {
        case .inbound: (inbound, inboundPage) = (other.inbound, other.inboundPage)
        case .outbound: (outbound, outboundPage) = (other.outbound, other.outboundPage)
        case .similar: (similar, similarCursor) = (other.similar, other.similarCursor)
        case .annotations: (annotations, annotationsPage) = (other.annotations, other.annotationsPage)
        }
    }
    /// The documents this one refers to. Its own files are left out: they are listed as what it contains.
    var linkedDocuments: [OutboundRef] { linked.filter { $0.linkType != Self.contains } }
    /// The document a file came with, which the file links to.
    var wholes: [OutboundRef] { linked.filter { $0.linkType == Self.contains } }
    var externalLinks: [OutboundRef] { outbound.filter { $0.targetDocId == nil } }
    /// The documents that refer to this one, without its own files.
    var linkingDocuments: [InboundRef] {
        let files = files
        return inbound.filter { !files.contains($0.sourceDocId) }
    }

    private static let contains = "contains"
    private var files: Set<String> { Set(attachments.map(\.id)) }
    private var linked: [OutboundRef] {
        let files = files
        return outbound.filter { ref in ref.targetDocId.map { !files.contains($0) } ?? false }
    }

    /// The document a link in the text leads to, when the library has it.
    func document(linkedAs url: URL) -> OutboundRef? {
        outbound.first { $0.targetDocId != nil && [$0.rawTarget, $0.normalizedTarget].contains(url.absoluteString) }
    }

    /// The text to read. The page already shows the title, which many sources also write above their text.
    var text: String { Self.text(document.content, without: document.title) }

    /// The text cut along its items, without the title above them.
    var segments: [DocumentBodyLayout.Segment] {
        guard let segments = itemLayout?.segments, case .text(let id, let markdown)? = segments.first else {
            return itemLayout?.segments ?? []
        }
        let rest = Self.text(markdown, without: document.title)
        return (rest.isEmpty ? [] : [.text(id: id, markdown: rest)]) + segments.dropFirst()
    }

    static func text(_ markdown: String, without title: String) -> String {
        let title = title.trimmingCharacters(in: .whitespaces)
        let body = markdown.drop { $0.isWhitespace }
        let line = body.prefix { !$0.isNewline }
        let marks = line.prefix { $0 == "#" }
        guard !title.isEmpty, (1 ... 6).contains(marks.count), line.dropFirst(marks.count).first == " ",
              line.dropFirst(marks.count).trimmingCharacters(in: .whitespaces) == title else { return markdown }
        return String(body.dropFirst(line.count).drop { $0.isWhitespace })
    }
}

/// The three paged lists of connections, each continued from its own cursor.
enum DesktopDocumentPagedList: String {
    case inbound, outbound, similar, annotations
}

/// Loads a document's page and the next page of any of its lists.
enum DesktopDocumentLoader {
    static let pageSize = 25

    /// A split document can be divided differently on a later collection. Like the portal, look
    /// through at most 20 other readable parts, stopping immediately when the reader closes.
    static func resolveItem(
        _ itemId: String,
        in original: DesktopDocumentRecord,
        read: (String) async throws -> DesktopDocumentRecord
    ) async throws -> DesktopDocumentRecord {
        let document = original.document
        guard !itemId.isEmpty, document.items?.contains(where: { $0.id == itemId }) != true,
              let series = document.continuation else { return original }
        let maximumOtherParts = 20
        var visited = Set<String>()
        for part in series.documents where !part.id.isEmpty && part.id != document.id {
            guard visited.count < maximumOtherParts else { break }
            guard visited.insert(part.id).inserted else { continue }
            try Task.checkCancellation()
            do {
                let candidate = try await read(part.id)
                try Task.checkCancellation()
                guard candidate.document.id == part.id, candidate.document.sourceId == document.sourceId,
                      candidate.document.items?.contains(where: { $0.id == itemId }) == true else { continue }
                return candidate
            } catch {
                if DesktopPlainFailure.isCancellation(error) { throw CancellationError() }
                // A part may have disappeared or become unreadable since this list was served.
            }
        }
        try Task.checkCancellation()
        return original
    }

    /// The document itself, with nothing beside it: the text can be read before the rest is there.
    static func read(id requestedId: String, itemId: String?, api: DesktopAPI) async throws -> DesktopDocumentRecord {
        func read(_ id: String) async throws -> DesktopDocumentRecord {
            let record: DesktopDocumentRecord = try await api.request("GET", "documents/" + pathPart(id))
            guard record.document.id == id else { throw DesktopAPIError.message("This document could not be opened. Go back and try again.") }
            return record
        }
        let original = try await read(requestedId)
        guard let itemId else { return original }
        return try await resolveItem(itemId, in: original, read: read)
    }

    /// `loaded` with everything the library knows about it.
    static func surroundings(of loaded: DesktopDocumentRecord, api: DesktopAPI) async throws -> DesktopDocumentContent {
        try Task.checkCancellation()
        let id = loaded.document.id
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
        let path = try "documents/" + pathPart(id)
        // Everything beside the document itself is optional, as on the portal: a list a library
        // cannot give (an older one, or one outside experimental mode) leaves its section out.
        async let people = optional { try await client.getDocumentPeople(id: id) }
        async let attachments = optional { try await client.getDocumentAttachments(id: id) }
        async let dates = optional { () -> [DesktopExtractedDate] in
            struct Dates: Decodable { let dates: [DesktopExtractedDate] }
            let reply: Dates = try await api.request("GET", path + "/dates")
            return reply.dates
        }
        async let annotations = optional { try await client.getDocumentAnnotations(id: id) }
        async let outbound = optional { try await client.getDocumentOutboundRefs(id: id, limit: pageSize) }
        async let inbound = optional { try await client.getDocumentInboundRefs(id: id, limit: pageSize) }
        async let similar = optional { try await client.getDocumentNearDupes(id: id) }
        async let graph = optional { try await client.getDocumentGraph(id: id) }
        async let status = optional { () -> Bool in
            struct Status: Decodable { let developer: Bool? }
            let reply: Status = try await api.request("GET", "status")
            return reply.developer == true
        }
        var content = DesktopDocumentContent(record: loaded)
        content.people = await people ?? []
        content.attachments = await attachments ?? []
        content.dates = await dates ?? []
        if let page = await annotations {
            content.annotations = page.annotations
            content.annotationsPage = page.pageInfo
        }
        if let page = await outbound {
            content.outbound = page.items
            content.outboundPage = page.pageInfo
        }
        if let page = await inbound {
            content.inbound = page.items
            content.inboundPage = page.pageInfo
        }
        if let page = await similar {
            content.similar = page.edges
            content.similarCursor = page.nextCursor
        }
        content.boundRows = await graph?.boundRows ?? []
        content.developer = await status ?? false
        return content
    }

    /// `content` with the next page of `list` added, skipping entries it already has.
    static func loadMore(
        _ list: DesktopDocumentPagedList,
        of loaded: DesktopDocumentContent,
        api: DesktopAPI
    ) async throws
        -> DesktopDocumentContent {
        var content = loaded
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
        let id = content.document.id
        switch list {
        case .inbound:
            guard let cursor = content.inboundPage?.nextCursor else { return content }
            let page = try await client.getDocumentInboundRefs(id: id, limit: pageSize, cursor: cursor)
            let known = Set(content.inbound.map(\.id))
            content.inbound += page.items.filter { !known.contains($0.id) }
            content.inboundPage = page.pageInfo
        case .outbound:
            guard let cursor = content.outboundPage?.nextCursor else { return content }
            let page = try await client.getDocumentOutboundRefs(id: id, limit: pageSize, cursor: cursor)
            let known = Set(content.outbound.map(\.id))
            content.outbound += page.items.filter { !known.contains($0.id) }
            content.outboundPage = page.pageInfo
        case .similar:
            guard let cursor = content.similarCursor else { return content }
            let page = try await client.getDocumentNearDupes(id: id, cursor: cursor)
            let known = Set(content.similar.map(\.id))
            content.similar += page.edges.filter { !known.contains($0.id) }
            content.similarCursor = page.nextCursor
        case .annotations:
            guard let cursor = content.annotationsPage?.nextCursor else { return content }
            let page = try await client.getDocumentAnnotations(id: id, cursor: cursor)
            let known = Set(content.annotations.map(\.id))
            content.annotations += page.annotations.filter { !known.contains($0.id) }
            content.annotationsPage = page.pageInfo
        }
        return content
    }

    /// The documents connected to this one, in date order, as the portal's Timeline shows them.
    static func trail(id: String, api: DesktopAPI) async throws -> DocumentEventTrail {
        try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport).documentTrail(id)
    }

    /// Files a developer note about this document.
    static func flag(documentId: String, title: String, note: String, api: DesktopAPI) async throws {
        try await DesktopDeveloperNote.file(targetType: "document", targetId: documentId, label: title, note: note, api: api)
    }

    private static func optional<T>(_ operation: () async throws -> T) async -> T? {
        do {
            return try await operation()
        } catch {
            if !DesktopPlainFailure.isCancellation(error) {
                desktopLibraryLog.info("A document section could not be loaded: \(String(describing: error), privacy: .private)")
            }
            return nil
        }
    }
}
