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
    var linkedDocuments: [OutboundRef] { outbound.filter { $0.targetDocId != nil } }
    var externalLinks: [OutboundRef] { outbound.filter { $0.targetDocId == nil } }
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

    static func load(id requestedId: String, itemId: String?, api: DesktopAPI) async throws -> DesktopDocumentContent {
        func read(_ id: String) async throws -> DesktopDocumentRecord {
            let record: DesktopDocumentRecord = try await api.request("GET", "documents/" + pathPart(id))
            guard record.document.id == id else { throw DesktopAPIError.message("This document could not be opened. Go back and try again.") }
            return record
        }
        // Resolve an item link before loading any side panels. Ordinary reads still load in parallel.
        let resolved: DesktopDocumentRecord?
        if let itemId {
            let original = try await read(requestedId)
            resolved = try await resolveItem(itemId, in: original, read: read)
        } else {
            resolved = nil
        }
        try Task.checkCancellation()
        let id = resolved?.document.id ?? requestedId
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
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
        let loaded: DesktopDocumentRecord
        if let resolved { loaded = resolved } else { loaded = try await read(id) }
        var content = DesktopDocumentContent(document: loaded.document)
        content.deviceName = loaded.deviceName
        content.streamId = loaded.streamId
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
        let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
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
        try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session).documentTrail(id)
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
