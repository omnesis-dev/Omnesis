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
        access = AccessClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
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

    /// Both the level overview and the editor follow the library's suggested counting delay.
    func scopePreview(_ policy: ScopePolicy) async throws -> ScopePreview {
        var poll = 0
        while true {
            let result = try await context.perform { [access] _ in try await access.scopePreview(policy) }
            switch result {
            case .pending(let delay):
                poll += 1
                try await Task.sleep(for: scopeRetryDelay(retryAfterMs: delay, attempt: poll))
            case .ready(let value):
                return value
            }
        }
    }

    func scopeUnchecked(_ policy: ScopePolicy, after: String? = nil) async throws -> ScopeUncheckedRecords {
        try await context.perform { [access] _ in try await access.scopeUnchecked(policy, after: after) }
    }

    func documentAccess(_ id: String, expectedSourceId: String) async throws -> DocumentAccessAudit {
        let audit = try await context.perform { [access] _ in try await access.documentAccess(documentId: id) }
        guard audit.documentId == id, audit.sourceId == expectedSourceId else { throw GatewayClient.Error.invalidResponse }
        return audit
    }

    func filterDetails(_ id: String) async throws -> DocumentFilterDetails {
        let result = try await context.perform { [access] _ in try await access.documentFilterDetails(documentId: id) }
        guard result.documentId == id else { throw GatewayClient.Error.invalidResponse }
        return result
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
        try await context.perform { _ = try await $0.admin.resyncSource(sourceId: sourceId, mode: .inPlace) }
    }
}
