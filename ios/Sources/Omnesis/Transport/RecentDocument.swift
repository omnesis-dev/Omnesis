// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One row of the `documents` arm of `RecentItemsResponse`.
public struct RecentDocument: Decodable, Identifiable, Hashable, Sendable {
    public let id: String
    public let sourceId: String
    public let externalId: String
    public let title: String
    public let contentPreview: String?
    public let documentType: String?
    public let relevanceScore: Double?
    public let sourceCreatedAt: String
    public let sourceUpdatedAt: String?
    public var preview: DocumentPreview?
    /// When the newest of the document and its attachments is from. Nil on a
    /// gateway that lists attachments as documents of their own.
    public var latestAt: String?
    /// The newest files attached to the document.
    public var attachments: [DocumentAttachment] = []
    /// How many files are attached, counting those not in `attachments`.
    public var attachmentCount: Int?
}

extension RecentDocument {
    /// How many attached files are not in `attachments`.
    public var otherAttachments: Int {
        max((attachmentCount ?? 0) - attachments.count, 0)
    }

    /// The document once one of its listed files is deleted.
    public func removingAttachment(id: String) -> RecentDocument {
        guard attachments.contains(where: { $0.id == id }) else { return self }
        var document = self
        document.attachments.removeAll { $0.id == id }
        document.attachmentCount = attachmentCount.map { $0 - 1 }
        return document
    }

    private enum CodingKeys: String, CodingKey {
        case id, sourceId, externalId, title, contentPreview, documentType
        case relevanceScore, sourceCreatedAt, sourceUpdatedAt, preview
        case latestAt, attachments, attachmentCount
    }

    /// Written out so an unreadable `preview` or attachment degrades to none
    /// for that row instead of failing the page.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        sourceId = try container.decode(String.self, forKey: .sourceId)
        externalId = try container.decode(String.self, forKey: .externalId)
        title = try container.decode(String.self, forKey: .title)
        contentPreview = try container.decodeIfPresent(String.self, forKey: .contentPreview)
        documentType = try container.decodeIfPresent(String.self, forKey: .documentType)
        relevanceScore = try container.decodeIfPresent(Double.self, forKey: .relevanceScore)
        sourceCreatedAt = try container.decode(String.self, forKey: .sourceCreatedAt)
        sourceUpdatedAt = try container.decodeIfPresent(String.self, forKey: .sourceUpdatedAt)
        preview = container.decodeDocumentPreview(forKey: .preview)
        latestAt = try container.decodeIfPresent(String.self, forKey: .latestAt)
        attachments = (try? container.decode([DocumentAttachment].self, forKey: .attachments)) ?? []
        attachmentCount = try container.decodeIfPresent(Int.self, forKey: .attachmentCount)
    }
}
