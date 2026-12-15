// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// Keep every page, preview and document bound to the library that opened the sheet.
@MainActor
struct DesktopFilterClient {
    private let context: DesktopAPIContext
    private let access: AccessClient

    var isCurrent: Bool { context.isCurrent }

    init(context: DesktopAPIContext) {
        self.context = context
        let api = context.api
        access = AccessClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
    }

    func filterEditor(sourceId: String) async throws -> SourceFilterEditor {
        try await context.perform { [access] _ in try await access.filterEditor(sourceId: sourceId) }
    }

    func loadScopePickerPages(
        request: ScopePickerRequest, previous: ScopeOptions?, cursor: String?, restoreCount: Int
    ) async throws -> ScopeOptions {
        try await context.perform { [access] _ in
            try await Omnesis.loadScopePickerPages(
                client: access, request: request, previous: previous, cursor: cursor, restoreCount: restoreCount
            )
        }
    }

    func checkIdentifier(type: String, value: String) async throws -> ScopeIdentifierCheck {
        try await context.perform { [access] _ in try await access.checkIdentifier(type: type, value: value) }
    }

    func scopePreview(_ policy: ScopePolicy) async throws -> ScopePreviewResponse {
        try await context.perform { [access] _ in try await access.scopePreview(policy) }
    }

    func scopeUnchecked(_ policy: ScopePolicy, after: String? = nil) async throws -> ScopeUncheckedRecords {
        try await context.perform { [access] _ in try await access.scopeUnchecked(policy, after: after) }
    }

    func documentBody(_ id: String, expectedSourceId: String) async throws -> String {
        try await context.perform { api in
            let record: DesktopDocumentRecord = try await api.request("GET", "documents/" + pathPart(id))
            guard record.document.id == id, record.document.sourceId == expectedSourceId else {
                throw GatewayClient.Error.invalidResponse
            }
            return record.document.content
        }
    }

    func resync(_ sourceId: String) async throws {
        try await context.perform { try await $0.admin.resyncSource(sourceId: sourceId, mode: .inPlace) }
    }
}
