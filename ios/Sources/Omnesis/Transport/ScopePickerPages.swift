// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public struct ScopePickerRequest: Sendable {
    public var sourceId: String
    public var field: String
    public var query: String
    public var parentId: String?
    public var device: String?

    public init(sourceId: String, field: String, query: String, parentId: String? = nil, device: String? = nil) {
        self.sourceId = sourceId
        self.field = field
        self.query = query
        self.parentId = parentId
        self.device = device
    }
}

public func appendScopeOptions(_ page: ScopeOptions, to previous: ScopeOptions?) throws -> ScopeOptions {
    guard let previous else { return page }
    guard previous.sourceId == page.sourceId, previous.field == page.field else {
        throw GatewayClient.Error.invalidResponse
    }
    var value = page
    value.items = previous.items
    for item in page.items {
        if let index = value.items.firstIndex(where: { scopeRefIdentityMatches($0.ref, item.ref) }) {
            value.items[index] = item
        } else {
            value.items.append(item)
        }
    }
    return value
}

public func loadScopePickerPages(
    client: AccessClient, request: ScopePickerRequest, previous: ScopeOptions?, cursor: String?, restoreCount: Int
) async throws
    -> ScopeOptions {
    let page = { (cursor: String?) in
        try await client.scopeOptions(
            sourceId: request.sourceId,
            field: request.field,
            query: request.query,
            parentId: request.parentId,
            device: request.device,
            cursor: cursor
        )
    }
    var value = try await page(cursor)
    guard value.sourceId == request.sourceId, value.field == request.field else { throw GatewayClient.Error.invalidResponse }
    if cursor != nil { return try appendScopeOptions(value, to: previous) }
    var visited: Set<String> = []
    while value.items.count < restoreCount, let next = value.nextCursor {
        try Task.checkCancellation()
        guard visited.insert(next).inserted else { throw GatewayClient.Error.invalidResponse }
        value = try await appendScopeOptions(page(next), to: value)
    }
    return value
}
