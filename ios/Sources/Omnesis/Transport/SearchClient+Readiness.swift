// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension SearchClient {
    /// GET `/search/readiness` — whether search by meaning is up, as of now.
    /// Nil from a gateway that does not report it.
    public func indexerReadiness() async throws -> IndexerReadiness? {
        struct Wrap: Decodable { let indexer: IndexerReadiness? }
        let (data, _) = try await dispatch(method: "GET", path: "/search/readiness", body: nil)
        return try decodeOrThrow(Wrap.self, from: data).indexer
    }

    /// GET `/documents/:id/dates` — the dates the gateway found in the document's text.
    public func documentDates(id: String) async throws -> [DocumentFoundDate] {
        struct Wrap: Decodable { let dates: [DocumentFoundDate]? }
        let (data, _) = try await dispatch(method: "GET", path: "/documents/\(percentEncode(id))/dates", body: nil)
        return try decodeOrThrow(Wrap.self, from: data).dates ?? []
    }

    /// GET `/admin/cognition/annotations/:store/:id/dependents` — what was built
    /// on one annotation. `store` is `person` or `doc`.
    public func annotationDependents(
        store: String,
        id: String,
        cursor: String? = nil
    ) async throws
        -> Page<AnnotationDependent> {
        let path = queryPath(
            "/admin/cognition/annotations/\(percentEncode(store))/\(percentEncode(id))/dependents",
            items: [
                URLQueryItem(name: "limit", value: "25"),
                URLQueryItem(name: "cursor", value: cursor),
            ]
        )
        let (data, _) = try await dispatch(method: "GET", path: path, body: nil)
        return try decodeOrThrow(Page<AnnotationDependent>.self, from: data)
    }
}

/// Whether search by meaning is up. `status` is open: a word this build does
/// not know means nothing to show.
public struct IndexerReadiness: Decodable, Equatable, Sendable {
    public let status: String?
    /// 0 to 1.
    public let progress: Double?
    public let stage: String?
    public let message: String?
    public let reason: String?
    public let keywordIndexingActive: Bool?

    public init(
        status: String?,
        progress: Double? = nil,
        stage: String? = nil,
        message: String? = nil,
        reason: String? = nil,
        keywordIndexingActive: Bool? = nil
    ) {
        self.status = status
        self.progress = progress
        self.stage = stage
        self.message = message
        self.reason = reason
        self.keywordIndexingActive = keywordIndexingActive
    }
}

/// One date found in a document. Resolved bounds carry their own granularity:
/// `2026`, `2026-08`, `2026-08-04`.
public struct DocumentFoundDate: Decodable, Equatable, Sendable {
    public let kind: String?
    public let resolvedStart: String?
    public let resolvedEnd: String?
    /// `before`, `after`, `since` or `until` on a one-sided range.
    public let mod: String?
    /// The words as written.
    public let text: String?

    public init(
        kind: String?,
        resolvedStart: String? = nil,
        resolvedEnd: String? = nil,
        mod: String? = nil,
        text: String? = nil
    ) {
        self.kind = kind
        self.resolvedStart = resolvedStart
        self.resolvedEnd = resolvedEnd
        self.mod = mod
        self.text = text
    }
}

/// Something the agent built on an annotation: an observation or a loop.
public struct AnnotationDependent: Decodable, Hashable, Identifiable, Sendable {
    public let kind: String
    public let id: String
    public let title: String?

    public init(kind: String, id: String, title: String?) {
        self.kind = kind
        self.id = id
        self.title = title
    }
}
