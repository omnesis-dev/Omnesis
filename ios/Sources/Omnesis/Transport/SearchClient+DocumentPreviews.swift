// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension SearchClient {
    /// The most documents one `POST /documents/bulk` accepts.
    static let bulkDocumentLimit = 100

    /// POST `/documents/bulk` — the kept picture of each listed document that
    /// has one, by document id. The documents an answer cites arrive as
    /// references that carry no picture, so a list of them asks here.
    public func documentPreviews(ids: [String]) async throws -> [String: DocumentPreview] {
        struct Body: Encodable {
            let ids: [String]
            let summary = true
        }
        struct Wrap: Decodable { let docs: [String: DocumentPreviewRow]? }

        var previews: [String: DocumentPreview] = [:]
        for start in stride(from: 0, to: ids.count, by: Self.bulkDocumentLimit) {
            let batch = Array(ids[start ..< min(start + Self.bulkDocumentLimit, ids.count)])
            let (data, _) = try await dispatch(
                method: "POST",
                path: "/documents/bulk",
                body: encoder.encode(Body(ids: batch))
            )
            for (id, row) in try decodeOrThrow(Wrap.self, from: data).docs ?? [:] {
                previews[id] = row.preview
            }
        }
        return previews
    }
}

/// One bulk row, read for its picture alone.
private struct DocumentPreviewRow: Decodable {
    let preview: DocumentPreview?

    private enum CodingKeys: String, CodingKey { case preview }

    init(from decoder: Decoder) throws {
        preview = try decoder.container(keyedBy: CodingKeys.self).decodeDocumentPreview(forKey: .preview)
    }
}
