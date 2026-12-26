// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What a list of documents can show beside their titles, by document id.
public struct DocumentPictures: Equatable, Sendable {
    public var previews: [String: DocumentPreview] = [:]
    public var captions: [String: DocumentCaption] = [:]

    public init(previews: [String: DocumentPreview] = [:], captions: [String: DocumentCaption] = [:]) {
        self.previews = previews
        self.captions = captions
    }

    /// The pictures the documents linked to another arrive with.
    public init(outbound: [OutboundRef], inbound: [InboundRef], similar: [NearDupEdge]) {
        let named = outbound.map { ($0.targetDocId, $0.preview) } + inbound.map { ($0.sourceDocId, $0.preview) }
            + similar.map { ($0.otherDocId, $0.preview) }
        for case (let id?, let preview?) in named {
            previews[id] = preview
        }
    }

    public func merging(_ other: DocumentPictures) -> DocumentPictures {
        DocumentPictures(
            previews: previews.merging(other.previews) { _, new in new },
            captions: captions.merging(other.captions) { _, new in new }
        )
    }
}

extension SearchClient {
    /// The most documents one `POST /documents/bulk` accepts.
    static let bulkDocumentLimit = 100

    /// POST `/documents/bulk` — the kept picture of each listed document that
    /// has one. The documents an answer cites arrive as references that carry
    /// none, so a list of them asks here. `described` adds what a model wrote
    /// about those pictures, which only the documents' full reply carries; the
    /// pictures stand without it.
    public func documentPictures(ids: [String], described: Bool = false) async throws -> DocumentPictures {
        var pictures = DocumentPictures()
        for (id, row) in try await pictureRows(ids: ids, summary: true) {
            pictures.previews[id] = row.preview
        }
        guard described, !pictures.previews.isEmpty else { return pictures }
        let rows = await (try? pictureRows(ids: pictures.previews.keys.sorted(), summary: false)) ?? [:]
        pictures.captions = rows.compactMapValues(\.caption)
        return pictures
    }

    private func pictureRows(ids: [String], summary: Bool) async throws -> [String: DocumentPictureRow] {
        struct Body: Encodable {
            let ids: [String]
            let summary: Bool
        }
        struct Wrap: Decodable { let docs: [String: DocumentPictureRow]? }

        var rows: [String: DocumentPictureRow] = [:]
        for start in stride(from: 0, to: ids.count, by: Self.bulkDocumentLimit) {
            let batch = Array(ids[start ..< min(start + Self.bulkDocumentLimit, ids.count)])
            let (data, _) = try await dispatch(
                method: "POST",
                path: "/documents/bulk",
                body: encoder.encode(Body(ids: batch, summary: summary))
            )
            try rows.merge(decodeOrThrow(Wrap.self, from: data).docs ?? [:]) { _, new in new }
        }
        return rows
    }

    /// The kept pictures alone.
    public func documentPreviews(ids: [String]) async throws -> [String: DocumentPreview] {
        try await documentPictures(ids: ids).previews
    }
}

/// One bulk row, read for its picture and the words about it alone.
private struct DocumentPictureRow: Decodable {
    let preview: DocumentPreview?
    let caption: DocumentCaption?

    private enum CodingKeys: String, CodingKey { case preview, caption }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        preview = values.decodeDocumentPreview(forKey: .preview)
        caption = values.decodeDocumentCaption(forKey: .caption)
    }
}
